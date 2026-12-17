# Kiến trúc và phạm vi nghiệp vụ

AS-IS giữ NestJS modular monolith + Next.js + SQL Server/TypeORM + LangChain/LangGraph và safe LangSmith outbox hiện có. Không thêm Redis, Kafka, vector DB, microservice hoặc Kubernetes. Ranh giới scoring, authorization và database mutation tiếp tục ở backend.

## Runtime sau thay đổi

```mermaid
flowchart LR
  U[Ứng viên / sinh viên / giảng viên / admin] --> FE[Next.js]
  FE --> API[NestJS auth / RBAC / resource authority]
  API --> Domain[CV / interview / mentor / planning / review / evaluation]
  Domain --> Facade[AiService + invocation envelope]
  Facade --> Engine[Business Agent engine / LangGraph runtime]
  Engine --> Facade
  Facade --> Provider[Unified provider interface]
  Provider --> Gate[SQL admission: priority / limits / lease / fencing]
  Gate --> Ollama[Configured local or private Ollama]
  Gate --> Mock[Explicit synthetic provider in isolated dev/test]
  API --> SQL[(SQL Server domain / jobs / checkpoints / audit)]
  Gate --> SQL
  Domain --> Runner[Separate signed WSL/Docker grader]
  Domain --> GH[GitHub evidence integration]
  Engine --> Outbox[Safe SQL telemetry outbox]
  Outbox --> Export[Bounded metadata exporter]
  Export --> LS[LangSmith]
```

Hai provider Ollama/mock là hai lựa chọn cấu hình loại trừ nhau; sơ đồ không phải fallback. Các cloud adapter cũ vẫn có để giữ compatibility nhưng bị cấm khi `AI_LOCAL_ONLY=true`. Không đổi primary sang provider mới trước qualification.

## Admission và phục hồi

```mermaid
stateDiagram-v2
  [*] --> QUEUED: SQL receipt + deadline
  QUEUED --> PROCESSING: serialized claim / capacity held
  PROCESSING --> PREPARED: model metadata / PDF prep
  PREPARED --> DISPATCHED: fenced dispatch marker
  DISPATCHED --> COMPLETED: validated response + live lease
  PROCESSING --> FAILED: expired before dispatch / release slot
  PREPARED --> FAILED: expired before dispatch / release slot
  DISPATCHED --> UNKNOWN_HOLD: crash / cancellation / transport uncertainty
  UNKNOWN_HOLD --> FAILED: operator confirms provider stopped / audit release
  QUEUED --> TIMED_OUT: deadline
  QUEUED --> CANCELLED: authorized control
```

PREPARED/DISPATCHED/UNKNOWN_HOLD là diễn giải các trường `status`, `dispatched`, `capacityHeld`, `errorCode`, không phải enum SQL mới. Unknown giữ capacity để tránh oversubscription. Timer recovery không replay business input; input không được serialize trong admission table.

`ai_local_control` khóa `UPDLOCK,HOLDLOCK` giữ cap chung giữa API workers cùng DB. Global/model/workload limits và priority aging bảo vệ tài nguyên. Những giá trị này không điều khiển trực tiếp GPU driver; Ollama process còn cần `OLLAMA_NUM_PARALLEL`, `OLLAMA_MAX_LOADED_MODELS`, `OLLAMA_MAX_QUEUE` phù hợp. Limits API, SQL pool và CV worker là per-process, phải nhân theo số replica.

## Tất cả Agent/workload hiện có

Registry có11 business Agent definitions và1 knowledge-assistant. Tên Agent không bảo đảm mỗi execution phải là agent loop; policy structured/agentic hiện có được giữ.

| Agent / task | Mục đích / integration | Recovery boundary |
|---|---|---|
| cv-analyst | bằng chứng CV → facts, schema backend | CV revision, lease, facts checkpoint; chờ runtime thay vì hao attempt |
| role-matcher | facts + career catalog → role proposal | current catalog/context hash; backend chọn/lưu theo rule |
| interview-coordinator | gợi ý slot đã qualified | booking capacity transaction; không tự tạo slot từ model |
| interview-conversation | câu hỏi / clarify theo phiên | session ownership/count/answer ledger; realtime error rõ, không tự bịa câu hỏi |
| interview-evaluator | rubric + answers → đề xuất đánh giá | backend rubric/scoring/decision hiện hành; không thay rule tuyển dụng |
| project-planner | project context → sprint plan | reviewed plan/version; domain commit authority |
| code-reviewer | source evidence + trusted tests → review | immutable SHA, task version, review lease; runner riêng, giảng viên xác nhận điểm |
| learning-mentor | hội thoại và retrieval có phân quyền | SQL message ordering/lease/cancel; không gộp context người khác |
| performance-advisor | context sinh viên → recommendation | actor/resource scope + schema; không cấp quyền mới |
| replacement-advisor | context tham gia → replacement advice | backend rules/commit policy, không tự thay sinh viên từ prompt |
| instructor-assistant | evaluation context → hỗ trợ nhận xét | owner/grants và version được recheck |
| knowledge-assistant | retrieval/tools theo nguồn cho phép | private checkpoint, bounded tool loop, resource visibility |
| cv-quality-screening (structured task) | PDF hình ảnh + rubric → quality proposal | verified page count, vision capability, same output validator; không phải Agent thứ13 |

Model routing cho cả12 Agent qua cùng AiService/provider contract; không viết Ollama URL trong từng Agent. Registry policy và schema vẫn authority. Thay strategy cần dataset/approval gates hiện có; không tự chuyển mọi Agent sang one-call chỉ vì đổi provider.

## Lifecycle quan trọng

```mermaid
sequenceDiagram
  participant C as Candidate
  participant API as NestJS
  participant DB as SQL Server
  participant W as CV worker
  participant G as AiService/admission
  participant O as Ollama
  C->>API: Upload + verify CV
  API->>DB: Durable application / private document
  W->>O: Cached tags / required capability metadata
  alt AI unavailable
    W->>DB: WAITING_FOR_AI; preserve attempts/data
    API-->>C: Waiting status
  else Required runtime available
    W->>DB: Claim current revision + lease
    W->>G: Prepared context / strict schema
    G->>DB: Budget + queued receipt + fenced claim
    G->>O: Bounded structured inference
    O-->>G: Actual output/usage
    G->>DB: Validated run/receipt
    W->>DB: Domain guard + persist facts/match/booking
    API-->>C: Real domain outcome
  end
```

## Trạng thái qualification

Unit/HTTP contract tests cho Ollama/mock, SQL admission/recovery, actual backend process crash và offline startup đã chạy trong development. E2E hiện có tiếp tục chạy với SQL thật/fake integrations, không gọi model trả phí. Qualification từng arrival level cho full CV, phỏng vấn đồng thời, mixed grading và production rollback/reboot vẫn cần log hoàn chỉnh trước khi công bố đạt.

Không tuyên bố graph recovery giải quyết mọi side effect: CV/bookings, task state, GitHub effects, email delivery và signed runner có idempotency/authority khác nhau. Admission state không đủ chứng minh business success. Không tự resume code review/decision hoặc gửi lại mail từ một receipt hết lease.
