import test, { describe } from "node:test"
import assert from "node:assert"
import {
  countCoverage,
  coverageUrl,
  domainsOf,
  independentCoverage,
  kstWeek,
  parseRss,
  type RssItem,
} from "./coverage"

// npx tsx --test .claude/skills/wiki-news/coverage.test.ts

const ORIGINAL = "Tesla rolls out FSD v15 with Reality View"

/** Google News RSS의 꼴을 딴 고정 RSS. 2026-w47은 한국 시각 2026-11-16(월)~22(일)이다. */
function rss(items: { title: string; outlet: string; url: string; pubDate: string }[]): string {
  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><rss version="2.0"><channel>',
    "<title>Google News</title>",
    ...items.map(
      (i) =>
        `<item><title>${i.title} - ${i.outlet}</title><link>https://news.google.com/rss/articles/x?oc=5</link>` +
        `<pubDate>${i.pubDate}</pubDate><description>&lt;a href="x"&gt;${i.title}&lt;/a&gt;</description>` +
        `<source url="${i.url}">${i.outlet}</source></item>`,
    ),
    "</channel></rss>",
  ].join("")
}

const FIXTURE = rss([
  // 세는 것: 서로 다른 매체 셋. Electrek는 두 번 나와도 하나다.
  {
    title: "Tesla FSD v15 review: Reality View is a big step",
    outlet: "Electrek",
    url: "https://electrek.co",
    pubDate: "Sat, 21 Nov 2026 10:00:00 GMT",
  },
  {
    title: "Hands-on with Reality View in FSD v15",
    outlet: "Electrek",
    url: "https://electrek.co",
    pubDate: "Sun, 22 Nov 2026 02:00:00 GMT",
  },
  {
    title: "Tesla's new FSD shows a 3D world &amp; more",
    outlet: "The Verge",
    url: "https://www.theverge.com",
    pubDate: "Fri, 20 Nov 2026 18:00:00 GMT",
  },
  // 한국 시각 월요일 0시 10분(UTC 일요일 15시 10분)이라 그 주 안이다.
  {
    title: "What FSD v15 changes for drivers",
    outlet: "Teslarati",
    url: "https://www.teslarati.com",
    pubDate: "Sun, 15 Nov 2026 15:10:00 GMT",
  },
  // 빼는 것: 배포처, 모음·주가 사이트, 재게재, 발표 주체의 자사 매체, 그 주 밖.
  {
    title: "Tesla announces Full Self-Driving v15",
    outlet: "PR Newswire",
    url: "https://www.prnewswire.com",
    pubDate: "Sat, 21 Nov 2026 01:00:00 GMT",
  },
  {
    title: "Tesla stock moves after FSD v15",
    outlet: "Yahoo Finance",
    url: "https://finance.yahoo.com",
    pubDate: "Sat, 21 Nov 2026 03:00:00 GMT",
  },
  {
    title: "Tesla rolls out FSD v15 with Reality View!",
    outlet: "Auto News Daily",
    url: "https://autonewsdaily.example",
    pubDate: "Sat, 21 Nov 2026 04:00:00 GMT",
  },
  {
    title: "FSD v15 release notes",
    outlet: "Tesla",
    url: "https://www.tesla.com",
    pubDate: "Sat, 21 Nov 2026 05:00:00 GMT",
  },
  // 한국 시각 다음 월요일 0시 30분(UTC 일요일 15시 30분)이라 그 주 밖이다.
  {
    title: "A week with Tesla FSD v15",
    outlet: "InsideEVs",
    url: "https://insideevs.com",
    pubDate: "Sun, 22 Nov 2026 15:30:00 GMT",
  },
  {
    title: "Tesla teases next FSD",
    outlet: "Wired",
    url: "https://www.wired.com",
    pubDate: "Sat, 14 Nov 2026 12:00:00 GMT",
  },
])

const input = { week: "2026-w47", title: ORIGINAL, domains: ["tesla.com"] }

describe("RSS 읽기", () => {
  test("매체 꼬리를 뗀 제목, 매체, 도메인, pubDate를 읽고 엔티티를 푼다", () => {
    const items = parseRss(FIXTURE)
    assert.strictEqual(items.length, 10)
    assert.deepStrictEqual(items[2], {
      title: "Tesla's new FSD shows a 3D world & more",
      outlet: "The Verge",
      domain: "theverge.com",
      pubDate: "Fri, 20 Nov 2026 18:00:00 GMT",
    } satisfies RssItem)
  })
})

describe("독립 보도 수", () => {
  const result = independentCoverage(parseRss(FIXTURE), input)
  const why = (outlet: string) =>
    result.excluded.filter((e) => e.outlet === outlet).map((e) => e.why)

  test("서로 다른 매체를 하나씩 센다", () => {
    assert.strictEqual(result.count, 3)
    assert.deepStrictEqual(result.outlets, ["Electrek", "The Verge", "Teslarati"])
  })

  test("배포처 이름 목록에 든 곳과 모음·주가 사이트를 빼다", () => {
    assert.deepStrictEqual(why("PR Newswire"), ["배포처·모음"])
    assert.deepStrictEqual(why("Yahoo Finance"), ["배포처·모음"])
  })

  test("원문 제목과 거의 같은 제목을 재게재로 뺀다", () => {
    assert.deepStrictEqual(why("Auto News Daily"), ["재게재"])
  })

  test("발표 주체의 도메인 아래 매체를 뺀다", () => {
    assert.deepStrictEqual(why("Tesla"), ["발표 주체"])
  })

  test("한국 시각 그 주 밖의 기사를 뺀다", () => {
    assert.deepStrictEqual(why("InsideEVs"), ["기간"])
    assert.deepStrictEqual(why("Wired"), ["기간"])
  })

  test("빼는 조건이 없으면 같은 기사들이 모두 든다", () => {
    const all = independentCoverage(parseRss(FIXTURE), { ...input, title: "", domains: [] })
    // 배포처·모음과 그 주 밖만 빠진다.
    assert.strictEqual(all.count, 5)
  })
})

describe("판별 질의의 주소와 기간", () => {
  test("한국 시각 그 주는 UTC 전 일요일 15시부터 이레다", () => {
    const { from, to } = kstWeek("2026-w47")
    assert.strictEqual(new Date(from).toISOString(), "2026-11-15T15:00:00.000Z")
    assert.strictEqual(new Date(to).toISOString(), "2026-11-22T15:00:00.000Z")
  })

  test("질의는 전 일요일부터 다음 월요일 전까지 묻고, 판의 인자를 붙인다", () => {
    const url = new URL(coverageUrl('"Reality View" Tesla', "ko", "2026-w47"))
    assert.strictEqual(
      url.searchParams.get("q"),
      '"Reality View" Tesla after:2026-11-15 before:2026-11-23',
    )
    assert.strictEqual(url.searchParams.get("hl"), "ko")
    assert.strictEqual(url.searchParams.get("ceid"), "KR:ko")
  })
})

describe("셈", () => {
  const response = (status: number, body = "") => ({
    ok: status === 200,
    status,
    text: async () => body,
  })
  const query = { ...input, query: '"Reality View" Tesla', edition: "en-US" as const }

  test("HTTP 오류는 쉬었다 다시 부른다", async () => {
    const replies = [response(503), response(200, FIXTURE)]
    const result = await countCoverage(query, {
      fetch: async () => replies.shift()!,
      sleep: async () => {},
    })
    assert.strictEqual(result.count, 3)
  })

  test("오류가 이어지면 셈이 실패한다", async () => {
    await assert.rejects(
      countCoverage(query, { fetch: async () => response(503), sleep: async () => {} }),
      /HTTP 503/,
    )
  })

  test("0건이면 한 번 다시 부르고, 그래도 0건이면 0이다", async () => {
    let calls = 0
    const result = await countCoverage(query, {
      fetch: async () => (calls++, response(200, rss([]))),
      sleep: async () => {},
    })
    assert.strictEqual(calls, 2)
    assert.strictEqual(result.count, 0)
  })
})

describe("발표 주체의 도메인", () => {
  const base = {
    week: "2026-w47",
    title: "t",
    outlet: "o",
    date: "2026-11-20",
    verdict: "싣기" as const,
    reason: "",
  }

  test("primary_domain과, 1차 발표를 실으면 그 원문의 호스트다", () => {
    assert.deepStrictEqual(
      domainsOf({
        ...base,
        url: "https://www.tesla.com/blog/fsd",
        kind: "1차",
        primary_domain: "tesla.com",
      }),
      ["tesla.com"],
    )
    assert.deepStrictEqual(
      domainsOf({
        ...base,
        url: "https://electrek.co/x",
        kind: "제3자",
        primary_domain: "tesla.com",
      }),
      ["tesla.com"],
    )
  })
})
