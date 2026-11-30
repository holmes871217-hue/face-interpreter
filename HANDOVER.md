# HANDOVER: 인수인계 (2026-11-30 기준)

> 초안 · 작성: Claude Code · **GPT Work 검수 전**. 새 세션·검수자는 이 문서 → `PROJECT.md` → `docs/STATUS.md` 순서로 읽습니다.

## 1. 저장소 상태
| 항목 | 값 |
| --- | --- |
| 저장소 | `holmes871217-hue/face-interpreter` (GitHub) |
| main HEAD | `6767839` "One-tap test also reads zh/en with the Korean voice" — **배포됨**(GitHub Actions 성공 확인) |
| 배포 주소 | https://holmes871217-hue.github.io/face-interpreter/ |
| 작업 브랜치 | `work/agent-docs-repro-20261130` (main `6767839`에서 분기, **로컬만, 푸시 안 함**) |
| 원격 브랜치 | `main`만 있음 |

참고: `6767839`는 역할 분담 지시(2026-11-30) **전에** main에 푸시·배포된 마지막 커밋입니다. 그 뒤로 main은 건드리지 않았습니다.

## 2. 무엇이 되고 무엇이 안 되는가 (갤럭시 S22 울트라 + Chrome 158, 소유자가 붙여넣은 결과 기준)
| 항목 | 상태 | 근거 |
| --- | --- | --- |
| 엔진 로드 | 9초(모델 저장 후), 에러 없음 | 11:55, 13:38 결과 복사 |
| 한국어·일본어 합성(Seoyeon 목소리) | **안정.** 3번 실행 모두 통과, 받아쓰기가 개발 서버와 글자까지 같음 | STATUS "a03f739", "dbe01b4", "bf70184" |
| 영어 합성(Savannah) | **실패.** 3번 실행 중 2번은 4번 시도 모두 버림, 준비 28~34초 | 같은 곳 |
| 중국어 합성(Meilin) | **들쭉날쭉.** 0/4, 1번째 72%, 3번째 100% | 같은 곳 |
| 음성인식·번역(휴대폰) | 측정 안 함 | — |
| 소유자 목소리 등록 | 기능은 있음, 휴대폰 품질 측정 안 함 | — |
| 오프라인, 외부 전송 0건(휴대폰) | 측정 안 함(개발 서버에서만 확인) | PHASE0_REPORT 8-1 |
| iPhone | 기기 없음 | — |
| 카메라 번역(R11) | 조사 안 함 | — |

## 3. 지금 기다리는 것
- 소유자: 원클릭 테스트(배포 `6767839`) 결과 → 5·6번째(영·중을 Seoyeon으로)가 통과하는지. 목소리 탓인지 언어 탓인지 가르는 시험입니다.
- GPT Work: `docs/review/2026-11-30-review-request.md` 검수(문서 초안, 재현 결과, UI 시안 계획).

## 4. 디자인 도구 연결 확인 (2026-11-30, 읽기 전용 조회만)
| 도구 | 상태 | 비고 |
| --- | --- | --- |
| Figma (MCP) | 연결됨, 로그인 확인(`whoami`) | Starter 플랜, 좌석 **View**. View 좌석으로 팀 파일을 편집·생성할 수 있는지는 **확실하지 않음**. 파일은 만들지 않았음 |
| Claude Design | Claude 안의 "Design" 아티팩트 유형으로 쓸 수 있음(유형 목록에서 확인) | 단독 Claude Design(claude.ai/design)은 2026-12-14에 닫힌다고 도구 안내에 적혀 있음. 디자인 시스템 동기화 도구는 전용 절차(`/design-sync`)에서만 쓰게 되어 있어 쓰지 않음 |

새 연결을 만들거나 권한을 요청하지 않았습니다.

## 5. 개발 환경 메모
- 빌드: `cd bench && npm ci --ignore-scripts && npm run build`
- 개발 서버 재현: `npm run preview` 또는 `npx vite --port 4173` + Playwright Chromium(`--enable-unsafe-webgpu --use-webgpu-adapter=swiftshader`). CPU 에뮬레이션이라 **속도는 의미 없음**, shader-f16 없음.
- ZONOS 엔진 소스(패치 포함) 위치는 `bench/vendor/zonos3-engine/SOURCE.md` 참고.
