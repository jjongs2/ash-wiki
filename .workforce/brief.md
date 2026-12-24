# 제품 브리프

팀 전체가 일을 시작할 때 읽는다. 저장소의 규칙은 여기에 다시 적지 않고 정본을 가리킨다.

- **제품**: 자동차 임베디드 도메인의 공개 기술 위키. LLM이 쓰고, 주장마다 공개 출처로 검증해 인용한다.
- **고객**: 위키 독자. Product Owner는 저장소 소유자 한 명이다.
- **지금 중요한 것**: 게시된 내용이 출처와 맞는 것, 사이트와 의존성이 고장 없이 유지되는 것, 주간 소식이 끊기지 않는 것
- **지금 하지 않을 것**: 유지보수 세션이 스스로 새 주제나 새 기능을 만드는 것
- **예산과 제한**: Cloudflare Pages와 공개 저장소의 GitHub Actions. 유료 서비스를 쓰지 않는다. 세션은 소유자의 구독 한도를 다른 프로젝트와 나눠 쓴다.
- **실행 방법**: [README](../README.md#로컬-개발)
- **배포와 되돌리는 방법**: main에 머지되면 Cloudflare Pages가 바로 배포한다([배포](../docs/deploy.md)). 되돌릴 때는 되돌리는 PR을 머지한다.
- **말투**: [CLAUDE.md](../CLAUDE.md)의 문서 작성, [위키 규약](../docs/wiki-conventions.md)

## 정해진 것

- 자율 유지보수는 `workforce` 플러그인의 `autopilot` 스킬(공통 규칙)과 [autopilot.md](autopilot.md)(이 저장소의 규칙)를 따른다.
- 커밋, PR, 이슈의 꼴은 [CONTRIBUTING.md](../CONTRIBUTING.md)를 따른다.
