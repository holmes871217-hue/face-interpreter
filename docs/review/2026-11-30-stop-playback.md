# 통역 중단 시 재생 즉시 정지 (SPEC 7장 "사용자가 통역을 중단할 수 있도록") · 2026-11-30

> GPT 검수(PR #5, 762430b 대상) 요청. **합성 데이터와 가짜 오디오 장치로만 시험했습니다.** 실기기·실사용 음성·외부 서비스는 쓰지 않았습니다.
> PR #3 병합, main 수정, 배포, 터널은 하지 않았습니다.

## 1. 확인 (중복 작업·현재 경로)
- PR #3 보고서의 한계: "`playPcm` does not take a signal. Pressing stop prevents playback from starting but does not cut off a take that is already playing." → 다룬 작업 없음(중복 아님).
- 이 브랜치(수정 전)에서 확인한 경로:
  1. `playPcm`과 `StreamPlayer`가 중단 신호를 받지 않음 → 이미 나오는 소리를 끊지 못함
  2. 스트리밍 `synthesize`: 중단해도 예약된 소리가 계속 나오고, 늦게 온 조각도 재생됨
  3. 재시도형 `synthesizeVerified`: 내용 검사 중 중단돼도 뒤이어 재생을 시작함 → **다음 턴에 이전 음성이 들릴 수 있음**
  4. 통역 화면: 중단 신호를 합성 단계에서야 만듦 → 인식·번역 중 "통역 중단"이 아무것도 취소하지 않고, 잠시 뒤 번역 음성이 재생됨

## 2. 수정
| 파일 | 내용 |
| --- | --- |
| `bench/src/lib/audio.ts` | `StreamPlayer.stop()`: 예약된 소리 모두 정지, 버퍼 비움, **이후 들어오는 조각 무시**, 끝 대기 즉시 해제. 살아 있는 재생기 목록과 `stopAllPlayback()` 추가. `playPcm(pcm, sr, signal?)`: 이미 중단이면 시작 안 함, 재생 중 중단이면 즉시 끊고 AbortError |
| `bench/src/lib/tts.ts` | 스트리밍 `synthesize`: 중단 신호가 오면 재생기를 바로 멈춤(엔진이 스트림을 계속 보내도), 오류 시에도 멈춤. 재시도형 합성: `playPcm`에 신호 전달 |
| `bench/src/panels/PipelinePanel.tsx` | 중단 신호를 **턴 시작 때** 만들고 인식·번역 뒤마다 확인. "통역 중단" = 녹음 정지 + 턴 취소 + `stopAllPlayback()` |

## 3. 테스트 (`bench/src/lib/playback-stop.test.ts`, 8개)
가짜 AudioContext가 시작·정지된 소리를 기록합니다. 엔진도 가짜이고 합성 사인파만 씁니다.

| # | 시나리오 | 확인 |
| --- | --- | --- |
| 1 | `playPcm` 재생 중 중단 | 즉시 정지, AbortError, 재생기 목록 0 |
| 2 | 이미 중단된 신호로 `playPcm` | 소리 생성 0 |
| 3 | 재시도형: 내용 검사 중 중단(생성 뒤·재생 전) | **재생 시작 0** |
| 4 | 재시도형: 재생 중 중단 → 다음 턴 | 이전 소리 정지 유지, 다음 턴은 자기 소리 1개만 재생 |
| 5 | 스트리밍: 첫 조각 재생 중 중단(엔진이 중단을 받아 스트림 종료) | 정지, 늦은 조각 예약 0 |
| 6 | 스트리밍: **엔진이 중단을 무시하고 계속 보냄** | 중단 즉시 정지(엔진이 끝나기 전), 늦은 조각 예약 0 |
| 7 | 신호 없는 스트림에 `stopAllPlayback()`(중단 버튼의 안전장치) | 정지, 늦은 조각 무시 |
| 8 | 정상 재생 | 한 번 재생 후 정상 종료(변화 없음) |

- `npm test` **37/37 통과**(기존 29 + 8), `npm run build`(타입검사) 통과.
- 되돌리기 검증(하나씩 예전 동작으로):
  - `playPcm`이 신호를 무시 → 1~4번 **4개 실패**
  - 정지 뒤에도 조각을 받음 → 7번 실패
  - 스트리밍이 중단을 무시 → 6번 실패
- 6번은 되돌리기 검증 중 빈틈을 찾아 추가했습니다. 처음에는 가짜 엔진이 중단 즉시 스트림을 끊어서, 오류 처리 경로가 대신 막아 주는 바람에 "스트리밍이 중단을 무시"를 잡지 못했습니다. 실제 엔진이 중단 신호를 존중하는지는 **확실하지 않아** 두 경우를 모두 시험합니다.
- 한계: 통역 화면(`PipelinePanel`)의 턴 단위 중단은 화면 코드라 단위 테스트가 없습니다(타입검사만). 실제 소리·실기기 확인은 별도입니다.

## 4. PR #3과 합칠 때 (병합 계산으로 확인, 실제 병합 안 함)
- `tts.ts` 재시도형 본문이 충돌합니다. **PR #3 본문(`selectTake`)을 택하고** `play: pcm => playPcm(pcm, SAMPLE_RATE, opts.signal)`로 신호만 넘기면 됩니다. PR #3의 `selectTake`는 재생 직전에 중단 여부를 보지만, 재생 도중 중단은 이 신호가 있어야 끊깁니다.
- `PipelinePanel.tsx`
  - `row` 줄: PR #3의 `vsel`과 이번 턴 신호를 둘 다 살립니다.
  - PR #3의 `retryTts`: 자기 `AbortController`를 `abort.current`에 넣으므로, "통역 중단"(abort + `stopAllPlayback`)으로 함께 멈춥니다.
  - `stopAll` 줄: 이번 버전(`stopAllPlayback()` 포함)을 택합니다.

## 5. 함께 끝난 검사
- 배포용 빌드(로컬 `vite preview`, CSP·서비스워커 켜짐)에서 "🔬 계산 비교 진단" 끝까지 실행
  - 예제 3개 × 2회 모두 서버 기준값과 **일치**, 에러 없음
  - 근거: `docs/review/evidence/2026-11-30-diag/diag_ui_production_preview_report.txt`
