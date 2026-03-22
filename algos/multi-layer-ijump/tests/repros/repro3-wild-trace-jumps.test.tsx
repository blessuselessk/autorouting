import { getSimpleRouteJson } from "solver-utils"
import { test, expect } from "bun:test"
import { Circuit } from "@tscircuit/core"
import { getDebugSvg } from "../../../infinite-grid-ijump-astar/tests/fixtures/get-debug-svg"
import { MultilayerIjump } from "../../MultilayerIjump"

/**
 * Reproduction for issue #92: "Multilayer Ijump: Remove wild trace jumps"
 *
 * When the autorouter overcomes an obstacle in open space (wallDistance ===
 * Infinity), it would jump goalDistAlongTravelDir in ANY direction — even
 * away from the goal — because distAlongDir() uses Math.abs() and there was
 * no isGoalInTravelDir guard on that branch.
 *
 * This test places two pads on different layers with an obstacle between them
 * that forces the router to detour, triggering the wild jump bug.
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

test("repro3: no wild trace jumps when overcoming obstacle in open space", () => {
  const circuit = new Circuit()

  circuit.add(
    <board width="20mm" height="10mm" routingDisabled>
      {/* Source on the left, top layer */}
      <OneByOnePad name="U1" pcbX={-7} pcbY={0} layer="top" />
      {/* Goal on the right, bottom layer — forces a via */}
      <OneByOnePad name="U2" pcbX={7} pcbY={0} layer="bottom" />
      {/* Obstacle in the middle that forces a detour */}
      <OneByOnePad name="U_block" pcbX={0} pcbY={0} layer="top" />
      <trace from=".U1 > .pin1" to=".U2 > .pin1" />
    </board>,
  )

  const inputCircuitJson = circuit.getCircuitJson()
  const input = getSimpleRouteJson(inputCircuitJson, { layerCount: 2 })

  const autorouter = new MultilayerIjump({
    input,
    VIA_COST: 1,
    debug: true,
  })

  const solution = autorouter.solveAndMapToTraces()

  expect(
    getDebugSvg({ inputCircuitJson, autorouter, solution }),
  ).toMatchSvgSnapshot(import.meta.path)

  expect(solution).toHaveLength(1)

  // Verify no trace point is wildly far from the start-goal bounding box.
  // The trace should stay within a reasonable margin of the bounding box
  // defined by the two pads (x: -7 to 7, y: -5 to 5).
  const trace = solution[0]
  if (trace.type === "pcb_trace") {
    for (const point of trace.route) {
      if (point.route_type === "wire") {
        expect(Math.abs(point.x)).toBeLessThan(12)
        expect(Math.abs(point.y)).toBeLessThan(8)
      }
    }
  }
})
