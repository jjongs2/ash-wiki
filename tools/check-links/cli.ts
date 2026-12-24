import path from "node:path"
import { report, verdict, type Status } from "../check-content/report"
import type { Violation } from "../check-content/tree"
import { repoRoot } from "../repo"
import { checkLinks, loadTree } from "./links"

// 문서 링크 검사기. 무엇을 보는지는 docs/agents/domain.md의 ADR과 운영 문서 절에 있다.
// 사용: npm run check:links [-- <저장소 루트>]   기본은 이 저장소
const root = path.resolve(process.argv[2] ?? repoRoot)

const statuses: Status[] = []
const run = (id: string, violations: Violation[]) =>
  statuses.push(report(id, verdict(violations), violations))

run("links", checkLinks(loadTree(root)))

process.exitCode = statuses.includes("FAIL") ? 1 : 0
