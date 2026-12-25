// ash-wiki: 대문의 전장 배치도. 위에서 본 자동차 한 대에 주제를 얹고, 고른 주제의 문서를 그 아래에 보인다. 배치와
// 쓰임은 docs/engine.md의 대문 절에, 색은 docs/palette.md의 구역 색 절에 있다.
//
// 스크립트를 쓰지 않는다. 이름표는 라디오 단추이고, 고른 주제의 선과 문서 목록은 CSS의 :has()가 켠다. 그래서
// 화살표 키와 화면 낭독기가 브라우저의 라디오 단추 그대로 돈다.
//
// 도면은 두 벌이다. 넓은 칸에는 차가 누운 것을, 좁은 칸에는 앞이 위를 보고 선 것을 보인다. 이름표는 한 벌뿐이고,
// SVG 안의 글자가 아니라 도면 위에 얹은 HTML이라 도면이 줄어도 글자 크기가 그대로다.
//
// 차의 좌표 (u, v)는 u가 앞(0)에서 뒤(1000), v가 0에서 420이다. 누운 차는 (u, v)를, 선 차는 (v, u)를 그린다.
import type { Element, ElementContent } from "hast"

export interface CarTopic {
  tag: string // <구역>/<주제>
  name: string
  region: string // 구역의 표시 이름
  href: string // 태그 목록 페이지
  count: number
  pages: { title: string; href: string; slug: string }[] // 보일 차례대로
}

// 처음에 골라 두는 주제
const FIRST = "network/can"

// 고른 주제마다 보이는 문서 수. 3단(넓은 칸)과 2단(좁은 칸)에서 줄이 꽉 찬다.
export const CAR_PAGES_SHOWN = 12

const el = (
  tagName: string,
  properties: Element["properties"],
  children: ElementContent[] = [],
): Element => ({ type: "element", tagName, properties, children })
const text = (value: string): ElementContent => ({ type: "text", value })
const round = (n: number) => Math.round(n * 10) / 10

interface Drawing {
  name: "wide" | "tall"
  width: number
  height: number
  scale: number
  origin: [number, number]
}
const WIDE: Drawing = { name: "wide", width: 790, height: 498, scale: 0.64, origin: [126, 108] }
const TALL: Drawing = { name: "tall", width: 390, height: 628, scale: 0.48, origin: [94, 108] }

const place = ({ name, scale, origin: [x, y] }: Drawing, u: number, v: number): [number, number] =>
  name === "wide" ? [x + u * scale, y + v * scale] : [x + v * scale, y + u * scale]

type Pen = {
  line: (path: string, kind: string) => Element
  both: (path: string, kind: string) => Element[]
  box: (u: number, v: number, w: number, h: number, kind: string, radius?: number) => Element
}

const PAIR = /(-?[\d.]+) (-?[\d.]+)/g

function pen(drawing: Drawing): Pen {
  const line = (path: string, kind: string) =>
    el("path", {
      className: [`front-car-${kind}`],
      d: path.replace(PAIR, (_, u, v) => place(drawing, Number(u), Number(v)).map(round).join(" ")),
    })
  // 차는 v = 210을 축으로 좌우가 같다
  const mirrored = (path: string) => path.replace(PAIR, (_, u, v) => `${u} ${420 - Number(v)}`)
  return {
    line,
    both: (path, kind) => [line(path, kind), line(mirrored(path), kind)],
    box: (u, v, w, h, kind, radius = 4) => {
      const [x, y] = place(drawing, u - w / 2, v - h / 2)
      const [width, height] = drawing.name === "wide" ? [w, h] : [h, w]
      return el("rect", {
        className: [`front-car-${kind}`],
        x: String(round(x)),
        y: String(round(y)),
        width: String(round(width * drawing.scale)),
        height: String(round(height * drawing.scale)),
        rx: String(radius),
      })
    },
  }
}

function body({ both, box }: Pen): Element[] {
  return [
    ...both(
      "M 24 210 C 24 120 40 58 108 32 C 180 10 260 8 330 12 L 700 12 C 810 8 905 18 952 50 C 988 76 992 140 992 210",
      "line",
    ),
    ...both("M 292 210 C 270 210 268 120 300 52 L 392 84 C 372 130 370 170 370 210", "thin"),
    ...both("M 392 84 L 745 84 C 760 130 762 170 762 210", "thin"),
    ...both("M 745 84 L 862 58 C 884 110 888 160 888 210", "thin"),
    ...both("M 300 52 C 420 34 700 34 862 58", "thin"),
    ...both("M 285 120 C 190 104 110 116 52 150", "thin"),
    ...both("M 60 70 C 76 52 96 44 120 40 L 104 62 Z", "line"),
    ...both("M 968 84 C 960 66 948 56 930 48 L 938 74 Z", "line"),
    ...both("M 322 8 L 330 -22 L 352 -20 L 350 10", "line"),
    ...[190, 805].flatMap((u) => [6, 414].map((v) => box(u, v, 136, 38, "box", 9))),
  ]
}

// 꼬인 두 선(CAN)
function twisted({ line }: Pen, [u1, v1]: number[], [u2, v2]: number[]): Element[] {
  const [du, dv] = [u2 - u1, v2 - v1]
  const length = Math.hypot(du, dv)
  const steps = 16
  return [7, -7].map((amplitude) => {
    const points = Array.from({ length: steps + 1 }, (_, i) => {
      const t = i / steps
      const offset = Math.sin(t * Math.PI * 4) * amplitude * Math.min(1, 8 * t, 8 * (1 - t))
      return `${round(u1 + du * t - (dv / length) * offset)} ${round(v1 + dv * t + (du / length) * offset)}`
    })
    return line(`M ${points.join(" L ")}`, "wire")
  })
}

const arc = ({ line }: Pen, radius: number) =>
  line(
    `M ${Array.from({ length: 13 }, (_, i) => {
      const angle = -0.75 + (1.5 * i) / 12
      return `${round(735 + radius * Math.cos(angle))} ${round(210 + radius * Math.sin(angle))}`
    }).join(" L ")}`,
    "line",
  )

const BACKBONE = "M 215 110 L 215 310 L 800 310 L 800 110 Z M 215 210 L 440 210 M 560 210 L 612 210"

// 부품 하나. at은 지시선이 닿는 곳, hit은 누를 수 있는 자리(u, v, 폭, 높이), wide와 tall은 이름표의 지시선이 나가는
// 자리(도면의 좌표)다. 누운 차의 이름표는 위나 아래 줄에, 선 차의 이름표는 왼쪽이나 오른쪽 줄에 선다.
interface Part {
  draw: (pen: Pen) => Element[]
  at: [number, number]
  hit: [number, number, number, number][]
  wide: ["up" | "down", number]
  tall: ["left" | "right", number]
}

// 주제의 부품. 먼저 적은 것이 아래에 깔린다. 여기에 없는 주제는 표제란에 선다. 부품은 주제를 알아보기 쉽게 놓은
// 것이지 실제 차 한 대의 배치가 아니다.
const PARTS: Record<string, Part> = {
  "applications/battery-charging": {
    draw: ({ box, line }) => [
      box(525, 210, 410, 300, "area", 10),
      ...[1, 2, 3, 4, 5, 6, 7].map((i) =>
        line(`M ${round(320 + i * 51.2)} 60 L ${round(320 + i * 51.2)} 360`, "thin"),
      ),
      box(905, 395, 34, 22, "box"),
    ],
    at: [715, 350],
    hit: [[525, 210, 410, 300]],
    wide: ["down", 726],
    tall: ["right", 584],
  },
  "applications/adas": {
    draw: ({ box, line }) => [
      line("M 45 210 L -150 60 L -175 210 L -150 360 Z", "beam"),
      line("M 70 100 L -40 -20 L -90 70 Z", "beam"),
      line("M 70 320 L -40 440 L -90 350 Z", "beam"),
      box(50, 210, 30, 60, "box"),
    ],
    at: [60, 110],
    hit: [[-60, 210, 230, 260]],
    wide: ["up", 72],
    tall: ["left", 46],
  },
  "network/ethernet": {
    draw: ({ line }) => [line(BACKBONE, "backbone"), line(BACKBONE, "pulse")],
    at: [268, 310],
    hit: [
      [507, 310, 510, 26],
      [507, 110, 510, 26],
    ],
    wide: ["down", 58],
    tall: ["right", 164],
  },
  "network/vehicle-bus": {
    draw: ({ both, box }) => [
      ...both("M 215 110 L 300 44 L 480 34 L 640 34", "wire"),
      ...[480, 640].flatMap((u) => [34, 386].map((v) => box(u, v, 30, 22, "box", 2))),
    ],
    at: [480, 386],
    hit: [
      [560, 34, 200, 40],
      [560, 386, 200, 40],
    ],
    wide: ["down", 262],
    tall: ["right", 304],
  },
  "network/can": {
    draw: (pen) => [
      ...twisted(pen, [205, 96], [190, 22]),
      ...twisted(pen, [205, 324], [190, 398]),
      ...twisted(pen, [806, 96], [805, 22]),
      ...twisted(pen, [806, 324], [805, 398]),
    ],
    at: [196, 44],
    hit: [
      [198, 58, 50, 60],
      [198, 362, 50, 60],
      [806, 58, 50, 60],
      [806, 362, 50, 60],
    ],
    wide: ["up", 164],
    tall: ["left", 122],
  },
  "hardware/ee-architecture": {
    draw: ({ box }) => [215, 800].flatMap((u) => [110, 310].map((v) => box(u, v, 74, 50, "box"))),
    at: [225, 92],
    hit: [
      [215, 110, 74, 50],
      [215, 310, 74, 50],
      [800, 110, 74, 50],
      [800, 310, 74, 50],
    ],
    wide: ["up", 262],
    tall: ["left", 196],
  },
  "security/cybersecurity": {
    draw: ({ box }) => [box(536, 210, 240, 170, "guard", 12)],
    at: [600, 294],
    hit: [[536, 210, 260, 190]],
    wide: ["down", 490],
    tall: ["right", 444],
  },
  "hardware/mcu-soc": {
    draw: ({ box, both }) => [
      box(500, 210, 124, 124, "box", 6),
      ...[460, 487, 514, 541].flatMap((u) => both(`M ${u} 148 L ${u} 136`, "line")),
    ],
    at: [455, 140],
    hit: [[500, 210, 124, 148]],
    wide: ["up", 372],
    tall: ["left", 270],
  },
  "platform/rtos": {
    draw: ({ box }) => [box(500, 182, 92, 34, "area", 3)],
    at: [520, 170],
    hit: [[500, 180, 100, 46]],
    wide: ["up", 468],
    tall: ["left", 344],
  },
  "platform/autosar": {
    draw: ({ box }) => [box(500, 238, 92, 34, "area", 3)],
    at: [515, 250],
    hit: [[500, 240, 100, 46]],
    wide: ["down", 374],
    tall: ["right", 374],
  },
  "security/cryptography": {
    draw: ({ box, line }) => [
      box(628, 210, 34, 44, "box", 3),
      line("M 620 204 L 636 204 L 636 220 L 620 220 Z", "line"),
    ],
    at: [628, 190],
    hit: [[628, 210, 38, 50]],
    wide: ["up", 552],
    tall: ["left", 414],
  },
  "network/tcp-ip": {
    draw: ({ line }) => [line("M 645 203 L 684 203 M 645 217 L 684 217", "line")],
    at: [664, 218],
    hit: [[665, 210, 36, 46]],
    wide: ["down", 600],
    tall: ["right", 514],
  },
  "security/ota": {
    draw: ({ box, line }) => [
      box(702, 210, 38, 56, "box", 3),
      line("M 702 194 L 702 224 M 695 216 L 702 226 L 709 216", "line"),
    ],
    at: [702, 186],
    hit: [[702, 210, 40, 60]],
    wide: ["up", 634],
    tall: ["left", 484],
  },
  "network/v2x": {
    draw: (pen) => [34, 58, 82].map((radius) => arc(pen, radius)),
    at: [800, 170],
    hit: [[785, 210, 80, 120]],
    wide: ["up", 722],
    tall: ["left", 554],
  },
  "network/diagnostics": {
    draw: ({ box, line }) => [box(345, 322, 40, 26, "box", 3), line("M 335 322 L 355 322", "thin")],
    at: [345, 334],
    hit: [[345, 324, 46, 46]],
    wide: ["down", 160],
    tall: ["right", 234],
  },
}

// 이름표가 지시선과 만나는 줄
const EDGE = { up: 48, down: 432, left: 84, right: 306 }

const anchor = (drawing: Drawing, part: Part): [number, number] => {
  if (drawing.name === "wide") return [part.wide[1], EDGE[part.wide[0]]]
  return [EDGE[part.tall[0]], part.tall[1]]
}

const topicId = (tag: string) => tag.replaceAll("/", "-")
const regionColor = (tag: string) =>
  `--region: var(--region-${tag.split("/")[0]}, var(--region-other))`
// 고르거나 가리켰을 때 함께 켜지는 것. 켜는 규칙은 carFigure가 만든다.
const lit = (tag: string) => ({ "data-topic": topicId(tag), style: regionColor(tag) })

function drawing(shape: Drawing, topics: CarTopic[]): Element {
  const tools = pen(shape)
  const drawn = new Set(topics.map((topic) => topic.tag))
  const lead = (tag: string, part: Part) => {
    const [x, y] = anchor(shape, part)
    const [toX, toY] = place(shape, ...part.at).map(round)
    return el("g", { ...lit(tag) }, [
      el("path", { className: ["front-car-lead"], d: `M ${x} ${y} L ${toX} ${toY}` }),
      el("circle", { className: ["front-car-dot"], cx: String(toX), cy: String(toY), r: "3.5" }),
    ])
  }
  const parts = Object.entries(PARTS)
  return el(
    "svg",
    {
      className: [`front-car-${shape.name}`],
      viewBox: `0 0 ${shape.width} ${shape.height}`,
      ariaHidden: "true",
    },
    [
      ...body(tools),
      ...parts.map(([tag, part]) => el("g", { ...lit(tag) }, part.draw(tools))),
      ...parts.filter(([tag]) => drawn.has(tag)).map(([tag, part]) => lead(tag, part)),
    ],
  )
}

// 도면의 좌표를 칸에 대한 비율로 적은 CSS 변수. wide-와 tall- 가운데 보이는 도면의 것을 car.css가 고른다.
const position = (shape: Drawing, values: Record<string, [number, "width" | "height"]>) =>
  Object.entries(values)
    .map(([name, [n, side]]) => `--${shape.name}-${name}: ${round((n / shape[side]) * 1000) / 10}%`)
    .join("; ")

function label(topic: CarTopic, checked: boolean, part?: Part): Element {
  const id = `front-car-${topicId(topic.tag)}`
  const at = (shape: Drawing) => {
    const [x, y] = anchor(shape, part!)
    return position(shape, { x: [x, "width"], y: [y, "height"] })
  }
  // 가운뎃점 뒤에서 줄을 바꿀 수 있게 한다(배터리·충전)
  const name = topic.name
    .split(/(?<=·)/)
    .flatMap((piece, i) => (i === 0 ? [text(piece)] : [el("wbr", {}), text(piece)]))
  return el(
    "label",
    {
      className: ["front-car-label", ...(part ? [part.wide[0], part.tall[0]] : [])],
      "data-topic": topicId(topic.tag),
      style: [regionColor(topic.tag), ...(part ? [at(WIDE), at(TALL)] : [])].join("; "),
    },
    [
      el("input", { type: "radio", name: "front-car", id, checked }),
      el("span", { className: ["front-car-name"] }, name),
      el("span", { className: ["sr-text"] }, [text(", ")]),
      el("span", { className: ["front-car-count"] }, [text(`${topic.count}쪽`)]),
    ],
  )
}

// 부품 위에 얹는, 보이지 않는 누를 자리. 이름표와 같은 라디오 단추를 고른다. 화면 낭독기와 키보드는 이름표를 쓴다.
function hotspots(topic: CarTopic, part: Part): Element[] {
  return part.hit.map(([u, v, w, h]) => {
    const at = (shape: Drawing) => {
      const [x, y] = place(shape, u - w / 2, v - h / 2)
      const [width, height] = shape.name === "wide" ? [w, h] : [h, w]
      return position(shape, {
        x: [x, "width"],
        y: [y, "height"],
        w: [width * shape.scale, "width"],
        h: [height * shape.scale, "height"],
      })
    }
    return el("label", {
      className: ["front-car-hotspot"],
      htmlFor: [`front-car-${topicId(topic.tag)}`],
      ariaHidden: "true",
      "data-topic": topicId(topic.tag),
      style: `${at(WIDE)}; ${at(TALL)}`,
    })
  })
}

function panel(topic: CarTopic): Element {
  return el("div", { className: ["front-car-panel"], ...lit(topic.tag) }, [
    el("p", { className: ["front-car-title"] }, [
      el("strong", {}, [text(topic.name)]),
      el("span", { className: ["news-chip"] }, [text(topic.region)]),
      el("a", { href: topic.href, className: ["internal"], "data-slug": `tags/${topic.tag}` }, [
        text(`${topic.count}쪽 모두 보기`),
      ]),
    ]),
    el(
      "ul",
      {},
      topic.pages
        .slice(0, CAR_PAGES_SHOWN)
        .map((page) =>
          el("li", {}, [
            el("a", { href: page.href, className: ["internal"], "data-slug": page.slug }, [
              text(page.title),
            ]),
          ]),
        ),
    ),
  ])
}

/**
 * 전장 배치도를 그린다. topics는 구역 표에 적은 차례다.
 * - 부품이 있는 주제는 도면에, 없는 주제는 도면 아래 표제란에 선다. 새 주제는 부품을 정하기 전에도 표제란에서
 *   고를 수 있다. 부품이 있는데 구역 표에 없는 주제는 그림만 남고 이름표가 없다.
 * - 처음에는 FIRST를 골라 두고, 구역 표에 없으면 첫 주제를 고른다.
 */
export function carFigure(topics: CarTopic[]): Element | null {
  if (topics.length === 0) return null
  const chosen = topics.find((topic) => topic.tag === FIRST) ?? topics[0]
  const placed = topics.filter((topic) => PARTS[topic.tag])
  const row = (side: "up" | "down") =>
    placed
      .filter((topic) => PARTS[topic.tag].wide[0] === side)
      .sort((a, b) => PARTS[a.tag].wide[1] - PARTS[b.tag].wide[1])
  const labels = (list: CarTopic[]) =>
    list.map((topic) => label(topic, topic === chosen, PARTS[topic.tag]))
  const spots = Object.keys(PARTS).flatMap((tag) => {
    const topic = topics.find((topic) => topic.tag === tag)
    return topic ? hotspots(topic, PARTS[tag]) : []
  })
  // 고른 주제를 켜는 규칙과, 이름표나 부품을 가리킬 때 짝을 함께 켜는 규칙. 주제는 구역 표가 정하므로 여기서 만든다.
  const rules = topics.map(({ tag }) => {
    const id = topicId(tag)
    return [
      `.front-car:has([data-topic=${id}]:hover) [data-topic=${id}]{--front-car-on:var(--region)}`,
      `.front-car:has(#front-car-${id}:checked) [data-topic=${id}]{--front-car-on:var(--region);--front-car-tint:14%;--front-car-beam:26%;--front-car-lead:1.75;--front-car-shown:visible;--front-car-flow:front-car-flow}`,
    ].join("\n")
  })
  return el("div", { className: ["front-car"] }, [
    el("style", {}, [text(rules.join("\n"))]),
    // 검색 미리보기가 대문을 같은 문서에 한 벌 더 넣어도 단추가 한 묶음이 되지 않게 form으로 가른다. dialog 밖의
    // method="dialog"는 Enter를 눌러도 아무 데도 보내지 않는다.
    el("form", { className: ["front-car-sheet"], method: "dialog" }, [
      el("div", { role: "radiogroup", ariaLabel: "주제" }, [
        el("div", { className: ["front-car-drawing"] }, [
          drawing(WIDE, topics),
          drawing(TALL, topics),
          ...spots,
          ...labels(row("up")),
          ...labels(row("down")),
        ]),
        el(
          "div",
          { className: ["front-car-titleblock"] },
          labels(topics.filter((topic) => !PARTS[topic.tag])),
        ),
      ]),
    ]),
    el("div", { className: ["front-car-panels"] }, topics.map(panel)),
  ])
}
