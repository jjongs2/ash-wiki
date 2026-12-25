import test, { describe } from "node:test"
import assert from "node:assert"
import type { Element, ElementContent } from "hast"
import { CAR_PAGES_SHOWN, carFigure, type CarTopic } from "./car"

// 배치도를 그리는 함수가 seam이다. 주제 목록을 넣고, 나온 트리에서 고를 수 있는 것과 보이는 것만 본다.
const topic = (tag: string, name: string, count = 1): CarTopic => ({
  tag,
  name,
  region: "구역",
  href: `./tags/${tag}`,
  count,
  pages: Array.from({ length: count }, (_, i) => ({
    title: `${name} ${i + 1}`,
    href: `./${i + 1}`,
    slug: `${i + 1}`,
  })),
})

const all = (nodes: ElementContent[]): Element[] =>
  nodes.flatMap((node) => (node.type === "element" ? [node, ...all(node.children)] : []))
const having = (root: Element, className: string) =>
  all([root]).filter((node) =>
    (node.properties.className as string[] | undefined)?.includes(className),
  )
const textOf = (node: Element): string =>
  node.children
    .map((child) =>
      child.type === "text" ? child.value : child.type === "element" ? textOf(child) : "",
    )
    .join("")
const radio = (label: Element) => all([label]).find((node) => node.tagName === "input")!

describe("carFigure", () => {
  const known = [topic("hardware/mcu-soc", "MCU·SoC"), topic("network/can", "CAN", 20)]
  const unknown = topic("network/lin", "LIN")

  test("부품이 있는 주제는 도면에, 없는 주제는 표제란에 이름표가 선다", () => {
    const car = carFigure([...known, unknown])!
    const names = (className: string) =>
      having(having(car, className)[0], "front-car-label").map((label) => textOf(label))
    assert.deepStrictEqual(names("front-car-drawing"), ["CAN, 20쪽", "MCU·SoC, 1쪽"])
    assert.deepStrictEqual(names("front-car-titleblock"), ["LIN, 1쪽"])
  })

  test("CAN을 골라 두고, 없으면 첫 주제를 골라 둔다", () => {
    const chosen = (topics: CarTopic[]) =>
      having(carFigure(topics)!, "front-car-label")
        .map(radio)
        .filter((input) => input.properties.checked)
        .map((input) => input.properties.id)
    assert.deepStrictEqual(chosen([...known, unknown]), ["front-car-network-can"])
    assert.deepStrictEqual(chosen([unknown, known[0]]), ["front-car-network-lin"])
  })

  test("주제마다 단추, 켜는 규칙, 문서 목록이 하나씩 짝을 이룬다", () => {
    const car = carFigure([...known, unknown])!
    const ids = ["hardware-mcu-soc", "network-can", "network-lin"]
    const inputs = having(car, "front-car-label").map((label) => String(radio(label).properties.id))
    assert.deepStrictEqual(
      inputs.toSorted(),
      ids.map((id) => `front-car-${id}`),
    )
    const style = textOf(all([car]).find((node) => node.tagName === "style")!)
    for (const id of ids)
      assert.ok(style.includes(`:has(#front-car-${id}:checked) [data-topic=${id}]{`), id)
    assert.deepStrictEqual(
      having(car, "front-car-panel").map((panel) => panel.properties["data-topic"]),
      ids,
    )
    for (const spot of having(car, "front-car-hotspot"))
      assert.ok(inputs.includes(String(spot.properties.htmlFor)), String(spot.properties.htmlFor))
  })

  test(`문서는 받은 차례대로 ${CAR_PAGES_SHOWN}쪽까지 보이고, 모두 보기는 태그 목록으로 간다`, () => {
    const panel = having(carFigure(known)!, "front-car-panel")[1]
    const [more, ...pages] = all([panel]).filter((node) => node.tagName === "a")
    assert.deepStrictEqual(
      [textOf(more), more.properties.href],
      ["20쪽 모두 보기", "./tags/network/can"],
    )
    assert.deepStrictEqual(
      pages.map(textOf),
      Array.from({ length: CAR_PAGES_SHOWN }, (_, i) => `CAN ${i + 1}`),
    )
  })

  test("주제가 없으면 그리지 않는다", () => {
    assert.strictEqual(carFigure([]), null)
  })
})
