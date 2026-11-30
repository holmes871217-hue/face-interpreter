# CHANGELOG

> git 기록(`git log`)을 사람이 읽기 쉽게 정리한 것입니다. 날짜는 커밋 날짜입니다. 배포 = main 푸시 → GitHub Pages 자동 배포.
> 자세한 측정 결과는 `docs/STATUS.md`에 있습니다.

## [작업 브랜치 `work/agent-docs-repro-20261130`] — 미반영 (기준: main `6767839`)
- 관리 문서 초안 추가: `PROJECT.md`, `AGENTS.md`, `TASKS.md`, `HANDOVER.md`, `CHANGELOG.md`
- `CLAUDE.md`: 역할 분담과 "main 반영은 승인 뒤" 규칙을 맨 앞에 추가(기존 내용은 그대로 둠)
- `docs/review/2026-11-30-review-request.md`: 영·중 합성 재현 결과, 검수 근거, 모바일 UI 시안 3개 제작 계획
- 앱 코드 변경 없음

## 2026-11-30 (main, 배포됨)
- `6767839` 원클릭 테스트에 "영·중을 한국어 목소리(Seoyeon)로" 2개 추가 (갤럭시 결과 대기)
- `bf70184` STATUS: 갤럭시 원클릭 재측정 기록(ko/ja 정상, en 실패, zh 72%)
- `dbe01b4` "목소리 비교" 버튼, Whisper 출력 길이 제한(음성 1초당 12토큰)
- `a03f739` CI: `npm ci --ignore-scripts` (onnxruntime-node 바이너리 받기 시간 초과 해결)
- `87b5502` 안정 모드에 내용 검사 추가(기기 안 음성인식으로 합성음을 받아 적어 원문과 비교, 문자오류율 40% 넘으면 다시 합성)
- `93df0ab` STATUS: 시간측정 코덱 + 최소 예열로 갤럭시 4개 언어 통과 기록

## 2026-11-27 (main, 배포됨)
- `5e7dc84` 엔진 시작 방식 선택. 기본값을 시간측정 f16 코덱 + 최소 예열로 되돌림(q8 코덱은 갤럭시에서 소리 깨짐)
- `6512afc` STATUS: 갤럭시 첫 성공 기록
- `57673d2` 엔진 패치: 시작 단계 보고, 가벼운 시작. 서비스워커가 고정 리비전의 작은 HF 파일을 캐시(429 오류·오프라인 대비)
- `0ca1249` 새 배포 알림(version.json)
- `9f0a4ec` 서비스워커가 페이지를 항상 재검증(새 배포 바로 반영), 엔진 로드 실패 지점 기록
- `aabfd36` GPU device lost가 나면 자동 새로고침 후 다시 로드(최대 2회)
- `57b46b1` 원클릭 테스트, "결과 복사" 텍스트 보고서
- `edaa661` 안정 모드: 다 만든 뒤 길이·음량·NaN 검사, 다시 시도
- `61883fe`, `c93dabd`, `ac3bc35` 중국어 진단(목소리 × LACI × 시드), 음량·NaN 진단
- `3991eba` `CLAUDE.md`, `docs/SPEC.md`, `docs/STATUS.md` 추가
- `83e7a62` TTS: LACI, 길이 상한, 지터 버퍼, 언어별 목소리
- `52137c8`, `51cdd02` GitHub Pages 배포
- `20b0618` 컨테이너 검증 결과 기록, 반복 방지
- `e176f15` Phase 0 벤치마크 PWA와 조사 보고서
