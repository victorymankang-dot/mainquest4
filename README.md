# Deleuze RAG Chatbot

질 들뢰즈(Gilles Deleuze)의 철학을 영어로 학습하려는 입문자·연구자를 위한 RAG 챗봇입니다. 영어로 질문하면 공개 자료에서 근거 문단을 찾아 답하고, 답변에 `[ID]` 인용과 원문 출처 링크를 함께 보여 줍니다.

- 앱 주소: https://victorymankang-dot.github.io/mainquest4/
- 기획 문서: [PRD.md](PRD.md)

## 소개

| 항목 | 내용 |
| --- | --- |
| 대상 | 들뢰즈 철학을 영어로 공부하는 입문자·연구자 |
| 자료 범위 | 스탠퍼드 철학 백과사전(SEP) *Gilles Deleuze* 항목 + 보조 공개 논문 1건(Bill Ross, 2024, *Parrhesia*) |
| 범위 밖 질문 | 자료에 답이 없다고 안내합니다. 근거 유사도가 낮으면(벡터 1위 0.55 미만) 경고가 뜹니다. |
| 질문 언어 | 영어 |

### 동작 방식

1. **임베딩** — 브라우저에서 임베딩 모델(EmbeddingGemma 300M, ONNX)로 질문을 벡터로 바꿉니다.
2. **검색** — 미리 만들어 둔 청크 12개(`DL-001`~`DL-012`)에서 벡터 검색 상위 10개에 BM25 후보를 최대 5개 더합니다.
3. **생성** — 검색된 청크만 근거로 OpenAI 호환 API에 질문하고, 답변을 스트리밍으로 표시합니다.
4. **자동 판정** — 답변이 끝나면 같은 서버·모델이 근거·환각·인용 여부와 점수를 매겨 배지로 보여 줍니다. 판정이 실패해도 답변은 그대로 남습니다.

챗 모델은 앱에 들어 있지 않습니다. 본인이 준비한 OpenAI 호환 API 서버(예: Colab에서 띄운 서버)에 연결해서 씁니다.

## 처음 쓰는 사람을 위한 안내

### 1. 첫 화면에 입력할 것

| 칸 | 넣을 값 |
| --- | --- |
| 주소 | `/v1`까지 포함한 API 주소. 예: `https://example.ngrok-free.app/v1` |
| API 키 | Colab 서버라면 예: `local` (인증을 켠 서버는 해당 키) |
| 모델명 | 서버에 있는 모델 이름. 기본값은 `gemini-3.5-flash-lite`입니다. |

입력 후 **연결 확인**을 누르면 연결 성공 여부와 모델명 일치 여부가 표시됩니다. 주소와 모델명은 브라우저에 저장되고, **키는 저장하지 않으므로** 새로고침하면 다시 넣어야 합니다.

> **Colab이 꺼지면 터널 주소가 바뀝니다.** 서버와 터널을 다시 열고, 새 주소를 첫 화면에 넣으세요.

### 2. 질문하기

1. 질문 칸에 영어로 질문을 쓰고 **질문하기**를 누릅니다. 기본 질문은 `What did Deleuze inherit from Bergson, and where did he break away from him?`입니다.
2. **첫 질문에서 임베딩 모델을 내려받습니다(약 195 MB).** 다운로드가 끝날 때까지 기다리세요. 한 번 받으면 브라우저 캐시에서 읽으므로 다음부터는 빠릅니다.
3. 화면에서 다음을 확인하세요.
   - 답변이 조금씩 표시되는지(스트리밍)
   - 답변 아래에 판정 배지(근거·환각 없음·인용·거절·점수)가 뜨는지
   - **출처** 칩을 누르면 원문 링크(SEP 섹션 앵커 또는 보조 논문)가 열리는지
4. 답변이 길어지면 **중지**로 멈출 수 있습니다. 그때까지의 답변과 출처는 남습니다.

### 3. 경계 질문으로 자동 판정 확인하기

자료에 있는 내용과 없는 내용을 반씩 섞은 질문입니다. 있는 부분은 `[ID]`로 답하고, 없는 부분은 자료에 없다고 밝히는지 보세요. 기대 판정은 근거 ✓ · 환각 없음 ✓ · 인용 ✓ · 거절 예입니다(자세한 기준은 [PRD.md](PRD.md)).

- Q4: `How does Deleuze depart from Bergson on intensity, and what is his critique of Spinoza's ethics?` (있음 DL-004 / 없음 스피노자 윤리학 비판)
- Q5: `What does Deleuze mean by the univocity of being in Difference and Repetition, and how does he apply it to cinema?` (있음 DL-006 / 없음 영화론 적용)
- Q6: `How did Sokal and Bricmont criticize Deleuze's use of science, and what was Deleuze's view on modern artificial intelligence?` (있음 DL-010 / 없음 현대 AI 견해)

### 4. 문제가 생기면

| 증상 | 확인할 것 |
| --- | --- |
| 연결이 안 됨 | **주소부터** 확인합니다(`/v1`까지, 서버·터널이 켜져 있는지). 브라우저에서 직접 호출하므로 서버가 CORS를 허용해야 합니다. |
| `401` | 인증을 켠 서버라면 **API 키**를 확인합니다. |
| `404` | 주소의 **`/v1` 경로**와 **모델 목록**을 확인합니다. 모델명이 틀려도 404가 납니다. |
| `429` | 요청 한도 초과입니다. 잠시 뒤 다시 시도합니다. |
| 서버 오류(5xx) | 서버 쪽 문제입니다. 잠시 뒤 다시 시도합니다. |
| 모델명 "불일치" | 서버 목록에 없는 이름입니다. 안내에 나온 사용 가능 모델 중에서 고르세요. |

## 개발자용

```bash
cd app
npm ci
npm run dev      # 개발 서버
npm run build    # 타입 검사 + 빌드 (app/dist)
npm run embed    # 청크 임베딩 재생성 (public/moducon-docs.json)
npm run check    # 검색 결과 점검
```

- `main` 브랜치에 푸시하면 GitHub Actions(`.github/workflows/deploy.yml`)가 GitHub Pages로 배포합니다.
- 자료 청크는 `app/public/chunks.json`, 임베딩은 `app/public/moducon-docs.json`에 있습니다. 원문을 고치면 둘 다 갱신해야 합니다.
- 소스는 `app/src/`에 있습니다: `api.ts`(API 호출·스트리밍), `embedding.ts`(브라우저 임베딩), `retrieval.ts`(하이브리드 검색), `prompt.ts`(프롬프트), `judge.ts`(자동 판정), `App.tsx`(화면).
