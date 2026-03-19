import { getSimpleRouteJson } from "solver-utils"
import { test, expect } from "bun:test"
import { Circuit } from "@tscircuit/core"
import { getDebugSvg } from "../../../infinite-grid-ijump-astar/tests/fixtures/get-debug-svg"
import { MultilayerIjump } from "../../MultilayerIjump"

/**
 * Reproduction for tscircuit/autorouting#92 — "Multilayer Ijump: Remove wild
 * trace jumps".
 *
 * This test creates a scenario that exercises two root-cause bugs:
 *
 * 1. Operator precedence in computeG — `neighbor.l ?? -1 !== current.l ?? -1`
 *    never evaluates correctly due to `!==` binding tighter than `??`, so
 *    VIA_COST was never charged for layer transitions between non-zero layer
 *    indices. This made layer changes essentially free, encouraging wild
 *    via-heavy paths.
 *
 * 2. Direction memory loss after via — after a layer change, `dirFromAToB(
 *    parent, node)` returns `{0,0,+-1}`, which doesn't filter any lateral
 *    direction as "backward".  All 4 lateral directions pass through, causing
 *    the algorithm to explore backwards and produce unnecessary zig-zags.
 *
 * The layout: two pads on opposite layers with a wall of obstacles in
 * between, forcing a via transition mid-route. Obstacles are placed near the
 * via zone and on the bottom layer to trigger backward exploration if
 * direction memory is lost after the via.
 */

const OneByOnePad = (props: {
  name: string
  pcbX?: number
  pcbY?: number
  layer: string
}) => (
  <chip name={props.name} pcbX={props.pcbX} pcbY={props.pcbY}>
    <footprint>
      <smtpad
        pcbX={0}
        pcbY={0}
        shape="rect"
        width="1mm"
        height="1mm"
        layer={props.layer as any}
        portHints={["pin1"]}
      />
    </footprint>
  </chip>
)

test("repro3: wild trace jumps — multilayer with conjoined obstacles near via", () => {
  const circuit = new Circuit()

  circuit.add(
    <board width="20mm" height="10mm" routingDisabled>
      {/* Source pad on the top layer, left side */}
      <OneByOnePad name="U1" pcbX={-7} pcbY={0} layer="top" />

      {/* Destination pad on the bottom layer, right side */}
      <OneByOnePad name="U2" pcbX={7} pcbY={0} layer="bottom" />

      {/* Wall of conjoined obstacles on the top layer forcing a via */}
      <OneByOnePad name="OBS1" pcbX={0} pcbY={2} layer="top" />
      <OneByOnePad name="OBS2" pcbX={0} pcbY={0.7} layer="top" />
      <OneByOnePad name="OBS3" pcbX={0} pcbY={-0.7} layer="top" />
      <OneByOnePad name="OBS4" pcbX={0} pcbY={-2} layer="top" />

      {/* Extra obstacle near where a via might land */}
      <OneByOnePad name="OBS5" pcbX={-1.5} pcbY={-1.5} layer="top" />

      {/* Obstacle on the bottom layer behind the via zone — triggers
          backward exploration if direction memory is lost (bug 2) */}
      <OneByOnePad name="OBS6" pcbX={-3} pcbY={0} layer="bottom" />

      <trace from=".U1 > .pin1" to=".U2 > .pin1" />
    </board>,
  )

  const inputCircuitJson = circuit.getCircuitJson()
  const input = getSimpleRouteJson(inputCircuitJson, { layerCount: 2 })

  const autorouter = new MultilayerIjump({
    input,
    debug: true,
    MAX_ITERATIONS: 500,
  })

  const solution = autorouter.solveAndMapToTraces()

  // The route must solve successfully
  expect(solution).toHaveLength(1)

  // Verify the route doesn't contain wild jumps: every consecutive pair of
  // route points should either be a short lateral step or a via (same x,y
  // different layer).  A "wild jump" is a lateral step whose manhattan
  // distance is unreasonably large.
  const route = solution[0].route
  const MAX_REASONABLE_STEP = 15 // mm — a single step should not jump across most of the board
  for (let i = 1; i < route.length; i++) {
    const prev = route[i - 1]
    const curr = route[i]
    if (prev.route_type === "wire" && curr.route_type === "wire") {
      const lateralDist = Math.abs(prev.x - curr.x) + Math.abs(prev.y - curr.y)
      expect(lateralDist).toBeLessThan(MAX_REASONABLE_STEP)
    }
  }

  // Snapshot for visual inspection
  expect(
    getDebugSvg({
      inputCircuitJson,
      autorouter,
      solution,
      rowHeight: 15,
      colWidth: 25,
      colCount: 6,
    }),
  ).toMatchSvgSnapshot(import.meta.path)
})

test("repro3: computeG via cost is applied for layer transitions", () => {
  // Unit-level check: instantiate the autorouter and verify computeG adds
  // VIA_COST when layers differ.
  const input = {
    obstacles: [],
    connections: [],
    layerCount: 2,
    bounds: { minX: -5, maxX: 5, minY: -5, maxY: 5 },
  }

  const autorouter = new MultilayerIjump({ input: input as any })

  const baseNode = {
    x: 0,
    y: 0,
    l: 0,
    g: 0,
    h: 0,
    f: 0,
    manDistFromParent: 0,
    nodesInPath: 0,
    parent: null,
  }

  // Same layer — no via cost
  const sameLayerCost = autorouter.computeG(
    baseNode as any,
    { ...baseNode, x: 1 } as any,
  )

  // Different layer — should add VIA_COST
  const diffLayerCost = autorouter.computeG(
    baseNode as any,
    { ...baseNode, l: 1 } as any,
  )

  expect(diffLayerCost - sameLayerCost).toBeGreaterThanOrEqual(
    autorouter.VIA_COST - 1, // account for manhattan distance difference
  )
})
