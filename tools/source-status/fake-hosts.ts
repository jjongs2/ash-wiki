// 테스트 전용 preload. 로컬 테스트 서버(127.0.0.1) 밖으로 가는 fetch를 경로만 남기고 그 서버로 돌린다.
// 요청을 낸 시각을 헤더로 붙인다. 서버가 받은 시각은 연결이 늦어진 만큼 밀려, 요청 사이의 간격을 재지 못한다.
// 봇 차단 호스트 목록의 실제 호스트(예: www.iso.org)를 bib에 적은 채로 응답을 테스트가 정할 수 있다.
const serverOrigin = process.env.FAKE_HOSTS_ORIGIN!
const realFetch = globalThis.fetch

globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input))
  const local = url.hostname === new URL(serverOrigin).hostname
  const headers = new Headers(init?.headers)
  headers.set("x-sent-at", String(Date.now()))
  return realFetch(local ? url : new URL(url.pathname, serverOrigin), { ...init, headers })
}
