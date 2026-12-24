# 자율 유지보수

상태: 검토

## 요청 원문

> 자율 유지보수

Product Owner가 고른 답(2026-12-24):

- 방식: "계속 도는 자율 개발". 선택지의 설명은 "(소유자의 다른 저장소)처럼 진행 세션이 작업 세션을 이어서 엽니다. 할 일을 스스로 찾아 계속하지만 구독 한도를 가장 많이 쓰고, 열린 이슈가 3개뿐이라 지금은 과해 보입니다."였다.
- 맡을 일: "의존성과 보안", "주간 소식", "판 확인과 CI 고장", "위키 콘텐츠 점검". 설명 가운데 정해진 것은 "빠진 49~51주차도 채웁니다", "매달 도는 판 확인이 새 표준 판을 알리면 티켓으로 정리하고", "wiki-lint로 구역을 돌아가며", "뜻을 바꾸는 항목은 판단해 주셔야 합니다"다.
- 병합: "검사 통과하면 모두 자동". 설명은 "주간 소식과 콘텐츠까지 자동 병합합니다. 틀린 내용이 확인 없이 공개 사이트에 올라갈 수 있습니다."였다.

> study-platform은 라벨 방식 철회했어 (2026-12-24, 첫 구현을 보고한 뒤)

## 달라진 점

"검사 통과하면 모두 자동"에서 아래를 뺐다. 세션이 머지 조건과 제 지시를 스스로 바꾸는 것을 막으려는 것이다. PR 설명의 맨 위에서 Product Owner에게 알리고, 이 PR의 머지로 답을 받는다.

- 규칙과 검사를 바꾸는 PR. 목록은 [머지 조건](#머지-조건auto-mergeyml)의 5다.
- Dependabot의 GitHub Actions 업데이트. `.github/`를 바꾼다.
- 되돌린 의존성 업데이트가 다시 열린 것.

처음에는 세션이 `자동 병합` 라벨을 붙이는 방식으로 만들었다. 위의 말을 듣고, 소유자의 다른 저장소처럼 사람만 켜는 저장소 변수로 바꿨다. 라벨은 세션이 스스로 머지를 승인하는 셈이라 권한 검사에 막힌다.

## 목적

2026-12-01 뒤로 머지가 멈춰 검사를 통과한 의존성 PR 여섯 개와 보안 알림 7건이 남았고, 주간 소식은 세 주가 비었다. 사람이 붙어 있지 않아도 네 가지 유지보수가 이어지게 한다.

## 하는 것

- `.workforce/autopilot.md`: 작업 세션의 지시. 할 일 하나를 골라 PR을 올리고 머지와 배포를 확인한다.
- `.workforce/dispatcher.md`: 진행 세션의 지시. 보고를 받아 다음 작업 세션을 하나씩 연다.
- `.github/workflows/auto-merge.yml`, `tools/auto-merge/`: 저장소 변수 `AUTO_MERGE`가 켜져 있으면 자율 유지보수와 Dependabot의 PR을 검사 뒤 하나씩 머지한다.
- `ci.yml`에 `workflow_dispatch`: `GITHUB_TOKEN`의 머지는 main의 push 실행을 부르지 않으므로 머지한 job이 직접 부른다.
- `.claude/settings.json`: 병합 명령을 막는다.
- `CONTRIBUTING.md`, 결정 로그: "머지는 사람이 합니다"를 바꾼다.

## 하지 않는 것

- 새 기능이나 새 주제를 고르는 일. 할 일을 점수로 고르는 단계를 두지 않는다.
- 뜻을 바꾸는 린트 항목과 새 표준 판을 스스로 반영하는 일. 이슈로 정리하고, 소유자가 `ready-for-agent`를 붙이면 한다.
- 이미 열려 있는 AUTOSAR 판 전환 PR(#795)의 머지. 소유자에게 묻는 항목이 남아 있다.
- ticket-runner를 바꾸는 일. 실행이 저장소를 쥐고 있으면 세션을 열지 않는다.

## 머지 조건(auto-merge.yml)

기본 브랜치의 workflow와 스크립트만 돈다. PR의 코드는 받지도 실행하지도 않고, 의존성을 설치하지 않으며 캐시를 쓰지 않는다. 그래서 PR 하나가 자기 머지 조건을 고칠 수 없다.

이것은 실수를 막는 장치이지, 넘어간 세션을 가두는 경계가 아니다. 세션은 소유자의 계정으로 움직이므로 브랜치에 workflow를 push해 쓰기 토큰을 얻을 수 있다. 검사 도구를 간접으로 바꾸는 파일(`package-lock.json`, `patches/`)도 평소 유지보수에 필요해 막지 않는다. 이 구멍은 지금도 있고, 닫으려면 세션에 권한이 좁은 계정을 따로 주어야 한다. Product Owner에게 알린다.

- 저장소 변수 `AUTO_MERGE`가 `true`일 때만 돈다. 변수는 소유자만 바꾼다. 원격 세션의 GitHub 접근은 변수를 막고, 소유자의 컴퓨터에서 도는 세션은 `.claude/settings.json`이 막는다.
- 부르는 이벤트: `workflow_run`(CI 완료), `check_run`(`Cloudflare Pages`), `schedule`(두 시간마다), `workflow_dispatch`. 이벤트의 값은 쓰지 않고, 실행마다 열린 PR을 모두 훑는다. 놓친 이벤트는 다음 실행이 줍는다.
- 한 번에 하나만 돈다. job 이름은 `auto-merge`다. 필수 검사 `check`와 겹치지 않게 한다.
- 먼저 main의 head를 본다.
  - `ci.yml` 실행이 없으면 부르고 끝낸다. 앞 실행이 머지만 하고 죽은 경우를 줍는다.
  - CI나 배포가 도는 중이면 끝낸다. 한 시간 넘게 끝나지 않는 배포는 실패로 본다. 끝날 때 다시 불린다. 그래서 머지는 하나씩 되고, 고장 나면 무엇 때문인지 안다.
  - 실패했으면 `fix/autopilot-*` 브랜치의 PR만 본다.
- 열린 PR을 고치는 PR부터, 그다음 번호순으로 보고, 아래가 모두 참인 첫 번째 하나를 head의 SHA를 넘겨 squash 머지한다. 읽지 못한 PR은 건너뛰고 실패로 끝낸다.
  1. 이 저장소의 브랜치에서 main으로 가는 열린 PR이고, 초안이 아니고, main과 충돌하지 않는다.
  2. `ready-for-human` 라벨이 없다.
  3. `dependabot[bot]`이 열었거나, 저장소 소유자가 열었고 본문에 `<!-- autopilot -->`만 있는 줄이 있다. Dependabot PR은 같은 브랜치 이름으로 전에 머지된 것이 없고, `chore: 되돌린 의존성`으로 시작하는 소유자의 이슈가 열려 있지 않아야 한다.
  4. 그 SHA의 `pull_request` 이벤트로 돈 `.github/workflows/ci.yml` 실행(이 저장소의 브랜치에서 온 것) 가운데 가장 최근 것이 성공했다. 도는 것도 "가장 최근"에 든다. 브랜치가 `dependabot/`로 시작하면 `Cloudflare Pages` 검사(app slug `cloudflare-workers-and-pages`)의 가장 최근 것도 성공했다.
  5. 바꾼 파일(옛 이름 포함)에 사람이 머지할 파일이 없고, 받은 파일 수가 PR의 `changed_files`와 같다.
     - 어느 깊이든 `CLAUDE.md`, `CLAUDE.local.md`, `AGENTS.md`, `.mcp.json`, `.claude/` 아래. 저장소 루트의 `.claude/skills/wiki-news/outlets.md`만 된다.
     - `.github/`, `.workforce/`, `docs/agents/`, `tools/auto-merge/`, `tools/check-`로 시작하는 폴더, `CONTRIBUTING.md`, `ticket-runner.json`, 그리고 검사가 쓰는 설정과 도구(`tsconfig.json`, `.prettierignore`, `.prettierrc`, `.npmrc`, `.node-version`, `tools/repo.ts`, `tools/edition-status/cli.ts`와 `coverage.ts`)
     - `package.json`. 의존성의 버전 값만 바뀌었으면 된다. 되돌리는 PR도 자동으로 머지돼야 하고, 검사 목록을 비우는 것은 막아야 한다.
- 머지한 뒤 main에서 `ci.yml`을 `workflow_dispatch`로 부르고, 브랜치를 지운다. 이 차례를 지킨다. 브랜치 삭제의 실패는 넘긴다.
- 머지 직전과 다시 시도할 때마다 PR과 main의 head를 다시 읽고, main이 바뀌었으면 머지하지 않는다. 머지 호출이 실패했는데 이미 머지됐으면 이어서 한다. 405 같은 일시 실패는 짧게 세 번까지 한다.
- 권한: `contents: write`, `pull-requests: write`, `actions: write`, `checks: read`, `issues: read`. checkout에는 `persist-credentials: false`를 준다.

`ci.yml`에는 `workflow_dispatch`와 `permissions: contents: read`를 더한다.

## 실패 표

| 끊기는 시점                          | 남는 상태                                         | 복구                                                                                                       |
| ------------------------------------ | ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| 작업 세션이 PR 전에 죽음             | 브랜치만 있거나 아무것도 없음                     | 진행 세션이 6시간 뒤 멈춘 것으로 보고, 그 세션을 멈춰 보관한 다음 새로 연다. 새 세션이 브랜치를 이어받는다 |
| 작업 세션이 PR을 올린 뒤 죽음        | 검사를 통과하면 머지됨                            | 다음 세션이 main의 CI와 배포를 먼저 본다                                                                   |
| PR을 올린 뒤 고칠 것을 찾음          | 검사가 끝나면 머지될 수 있음                      | 초안으로 먼저 돌리고 고친다                                                                                |
| 이벤트를 놓침                        | 통과한 PR이 열려 있음                             | 두 시간마다 도는 실행이 줍는다                                                                             |
| 충돌, 검사 실패                      | 열려 있음                                         | 다음 세션이 새 일보다 먼저 본다                                                                            |
| 머지는 됐는데 CI 호출이 실패         | main의 CI가 없음                                  | 다음 실행이 부른다                                                                                         |
| `AUTO_MERGE`가 꺼짐                  | PR이 열린 채 쌓임                                 | 진행 세션이 알리고, 켜질 때까지 세션을 열지 않는다                                                         |
| 머지 뒤 main의 CI나 배포 실패        | 배포가 실패하면 사이트는 앞 배포 그대로           | 다음 일보다 먼저 되돌리는 PR을 올린다. 하나씩 머지하므로 어느 것인지 안다                                  |
| 되돌린 의존성의 PR이 다시 열림       | 되돌린 의존성 이슈가 열려 있는 동안 머지되지 않음 | 소유자가 그 버전을 받을지 정하고 이슈를 닫는다                                                             |
| 틀린 내용이 머지됨                   | 공개 사이트에 게시됨                              | 소유자가 되돌리거나 이슈를 단다. 미리 막지 못한다. Product Owner가 받아들인 위험이다                       |
| 깨지는 변경이 든 major가 검사를 통과 | 배포됨                                            | 머지 전에 릴리스 노트를 보는 단계가 없다. 되돌린다. Product Owner에게 알린다                               |
| 갓 나온 보안 릴리스가 악성           | 배포 빌드에서 실행됨                              | 보안 업데이트는 7일 cooldown을 따르지 않는다. 막지 못한다. Product Owner에게 알린다                        |
| 진행 세션이 끊김                     | 새 작업이 열리지 않음                             | 예비 예약이 하루 네 번 깨운다                                                                              |
| 구독 한도 도달                       | 작업이 멈춤                                       | 진행 세션이 `resetsAt` 뒤로 알림을 건다                                                                    |
| 같은 일이 되풀이해 실패              | PR이나 이슈가 남음                                | `ready-for-human`을 붙이고 다른 일로 간다. 잇달아 두 번 헛돌면 멈추고 알린다                               |
| 바깥 사람이 이슈나 댓글로 지시       | 공개 저장소라 누구나 쓸 수 있음                   | 소유자의 글만 지시로 본다. 표식은 소유자가 연 PR에서만 본다. fork PR은 머지 대상이 아니다                  |

막는 것은 머지 조건까지다. 게시된 내용의 옳고 그름은 각 스킬의 검증과 검토가 맡고, 머지 조건은 보지 않는다.

## 완료 조건

- [x] 머지 조건 다섯 개와 main의 상태가 하나씩 어긋난 경우와 모두 맞는 경우를 가짜 `gh`로 시험해, 맞을 때만 머지를 부른다. 시험은 `npm run check`에 든다.
- [x] API 응답을 읽지 못하거나, 받은 파일 수가 `changed_files`와 다르면 머지하지 않는다(시험).
- [x] 머지 응답을 잃은 경우, 브랜치가 이미 지워진 경우, 이미 머지된 PR로 다시 돌린 경우에 main의 CI가 불린다(시험).
- [x] 100개가 넘는 파일의 뒤쪽에 막는 파일이 있어도 머지하지 않는다(시험).
- [x] 이벤트의 값이 셸에 들어가지 않는다.
- [x] 저장소 변수가 꺼져 있으면 job이 돌지 않는다(workflow의 조건을 시험).
- [x] `npm run check`가 통과한다.
- [x] 두 지시문만 읽은 에이전트가 지금의 저장소에서 할 일을 고르면 순서대로 나온다(바꾸는 것 없이 시험. 검사를 통과한 의존성 PR은 GitHub가 머지하므로, 검사가 실패한 #791이 먼저다).

머지 뒤에만 볼 수 있는 것: 실제 자동 머지, main의 CI 호출, 진행 세션이 이어지는 것.

## 결정과 이유

- 머지 조건을 `ci.yml`의 job으로 두지 않는다. PR의 `ci.yml`이 돌기 때문에 그 PR이 조건을 지울 수 있다.
- 판단은 `tools/auto-merge/`의 스크립트에 두고 시험한다. workflow는 기본 브랜치를 받아 그 스크립트를 돌린다. 의존성을 설치하지 않도록 Node 내장 모듈과 `gh`만 쓴다.
- 새 라벨은 만들지 않는다. 할 일, 진행 중, 막힘은 이미 있는 `ready-for-agent`, `in-progress`, `ready-for-human`을 쓴다. ticket-runner와 서로 비켜 간다.
- 린트는 한 주에 한 구역, 같은 구역은 90일에 한 번이다. 비용이 가장 큰 일이라 그렇다.
- 빠진 소식은 오래된 주부터 채운다. 소식 조사가 지난 호와 견주기 때문이다.

## 관련 파일

`.github/workflows/ci.yml`, `.github/rulesets/main.json`, `docs/agents/pipeline-conventions.md`, `docs/agents/issue-tracker.md`, `docs/wiki-verification.md`(검토, 판 확인), `.claude/skills/wiki-news/`, `.claude/skills/wiki-lint/`, `docs/engine.md`(패치)

## 검토와 QA

첫 구현(라벨 방식)에서 나온 것 가운데 지금도 남는 것:

- 구현 전 권한 검토(`data-access-reviewer`), 지시문 모의 시험, 구현 뒤 검토(`code-reviewer`, `data-access-reviewer`), QA(`qa-lead`)의 지적을 반영했다. 끊긴 PR을 이어받지 못하는 것, 되돌린 주간 소식을 다시 게시하는 것, main이 고장 난 동안 멀쩡한 PR을 되돌리는 것 등이다.
- 접근성 검사와 독자 검토 캡처가 클라우드 세션의 브라우저로 돌지 않아 `CHROMIUM_PATH`를 받게 했고, 전체 빌드로 `npm run axe`를 돌려 확인했다.
- 받아들이지 않은 것: `package-lock.json`을 Dependabot PR에서만 허용하기(되돌리는 PR이 막힌다), 위키 규약 문서를 막기(린트와 소식이 약어 목록과 표를 늘 고친다. 규칙을 바꾸는 것은 지시문이 막힘으로 넘긴다).

저장소 변수 방식으로 바꾼 뒤:

- 검토(`code-reviewer`, `data-access-reviewer`)와 QA(`qa-lead`, 커밋 107fccf)의 지적을 반영했다. 되돌린 묶음 업데이트가 새 이름으로 다시 머지되는 것, 소유자의 답을 반영하기 전에 머지되는 것, 표식을 설명만 한 PR이 머지되는 것, 훑는 사이 main이 바뀌는 것, 액션 업데이트를 아무도 이어받지 않는 것이다.
- 머지 뒤 첫 자동 머지에서 볼 것: 룰셋의 `require_extra_approval_for_unattributed_changes`가 `GITHUB_TOKEN`의 머지를 막는지(문서로는 승인 0명이면 영향이 없다), main의 CI 호출, 다음 PR로 이어지는 것.
- 부르지 않은 역할: `art-director`(화면이 바뀌지 않는다), `product-planner`와 `proposal-reviewer`(할 일을 Product Owner가 골랐다), `software-architect`(이미 도는 구조를 옮겼다).
