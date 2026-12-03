# 질 들뢰즈(Gilles Deleuze) 철학 학습 RAG 챗봇 PRD

## 개요
- **대상 사용자:** 질 들뢰즈의 철학을 영어로 학습하려는 입문자 및 연구자
- **해결하려는 불편:** 스탠퍼드 철학 백과사전(SEP)의 방대한 원문에서 특정 개념이나 철학자 간의 관계(예: 베르그송과의 관계)를 직접 찾기 번거로움
- **한 문장 목표:** SEP의 질 들뢰즈 공개 자료와 보조 공개 논문 1건을 바탕으로 영어 질문에 답하고, 답변의 근거와 원문 출처를 함께 보여 줍니다.

## 목표
- 스탠퍼드 철학 백과사전(SEP)의 *Gilles Deleuze* 항목과 보조 공개 논문 1건(아래 '공개 자료')을 바탕으로 영어 질의응답을 제공합니다.
- 공개 문서를 검색하는 과정(임베딩, 벡터·BM25 검색)을 화면에 보여 주고, 답변에는 참고한 청크의 `[ID]`와 원문 출처를 표시합니다.
- OpenAI 호환 API의 답변을 스트리밍으로 표시하고, 자동 판정(judge) 결과와 배지를 함께 기록합니다.
- 질문에 'today', 'this year' 등 상대적인 시간 표현이 나오면 질문을 받은 시각(한국 시간, KST)을 기준으로 해석합니다.

## 비목표
- 로그인 및 사용자 계정 관리를 만들지 않습니다.
- SEP 전체 항목에 대한 전문 데이터베이스 검색과 서버 측 자동 크롤링을 만들지 않습니다.
- 한국어 번역, 다국어 지원, 모바일 최적화는 이번 범위에 포함하지 않습니다.

## 공개 자료
- **주 출처:** Stanford Encyclopedia of Philosophy — *Gilles Deleuze* (`https://plato.stanford.edu/entries/deleuze/`)
- **보조 출처 (결정됨):** Bill Ross (2024), "Order as Complexity — Deleuze's Departure from Bergson on Intensity", *Parrhesia* (로그인 없는 오픈액세스, `https://parrhesiajournal.org/wp-content/uploads/2024/08/5.-Bill-Ross-Order-as-Complexity.pdf`). SEP에 베르그송과의 단절을 직접 다룬 서술이 없어 이 한 건만 추가합니다. 청크 `DL-004`가 이 논문에 해당하며, 다른 외부 자료는 포함하지 않습니다.
- **수집 원칙:** 로그인 없이 열람 가능한 원문에서 11~15개의 독립된 사실 단위 청크(각 120자 이상)를 구성하며, 모든 청크에 `id`, `text`, `url`, `section`을 기록합니다. 현재 12개(`DL-001`~`DL-012`)입니다.
  - SEP 청크의 `url`에는 섹션 앵커를 붙입니다(예: `…/deleuze/#DiffRepe`). 앵커는 SEP 페이지의 실제 id를 따릅니다.
  - `text`에는 검수 표시를 넣지 않습니다. 원문 대조가 끝난 문장만 청크로 씁니다.
  - 각 청크 문장은 원문(SEP 또는 위 논문)에 있는 서술에 근거해야 하며, 원문에 없는 해석이나 용어는 덧붙이지 않습니다.
- **베르그송 관련 청크:** 계승은 `DL-001`~`DL-003`(SEP 2절), 단절은 `DL-004`(Ross 논문)가 다룹니다.

## 수용 기준
- 첫 화면의 소개 정보에 챗봇의 대상, 자료 범위(SEP *Gilles Deleuze*와 보조 논문 1건), 범위 밖 질문 처리 기준이 표시됩니다.
- 자료 안 질문 `"What did Deleuze inherit from Bergson, and where did he break away from him?"` 입력 시, `[ID]` 근거를 포함한 영어 스트리밍 답변과 원문으로 연결되는 출처 칩이 표시됩니다. 계승 부분은 SEP 청크, 단절 부분은 `DL-004`를 근거로 합니다.
- 자료 밖 질문 `"What should I prepare when golden rain falls from the sky?"` 입력 시, 자료에 답이 없다고 안내하며 자동 판정에서 `refusal: true`로 확인됩니다.
- 모든 답변 아래에는 자동 판정 배지(점수·평어)가 표시되며, 판정 요청이 실패하더라도 이미 생성된 답변 UI는 유지됩니다.
- 출처 칩을 누르면 해당 원문 URL(SEP 섹션 앵커 또는 보조 논문)을 확인할 수 있으며, API 서버 연결 실패 또는 `401` 인증 오류 시 안내 배너와 재시도 버튼이 표시됩니다.

## 운영 및 갱신
- `[결정 필요]` SEP 원문 개정 시 청크(`app/public/chunks.json`)와 임베딩(`app/public/moducon-docs.json`)을 점검·갱신할 주기 및 담당자 지정
