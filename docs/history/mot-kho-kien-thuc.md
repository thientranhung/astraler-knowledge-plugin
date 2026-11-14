# Một kho kiến thức cho cả Astraler: Cloudflare AI Search (thay v3)

Ngày 2026-11-13, bản 3. Thay `kb-api-v3.md` và mục tiêu 3 của `astra-mobile-method.md`. Bản 2 (Worker
tự dựng, D1 + Vectorize, tool `knowledge_*`) nằm trong lịch sử git. Anh Thiện chọn Cloudflare AI Search
và đã tạo instance cùng ngày.

## Đã chốt (anh Thiện, 2026-11-13)

- **Một kho kiến thức Astraler** ở `https://knowledge.astraler.com`: Cloudflare AI Search, tài khoản công ty,
  namespace `astraler`.
- **Instance `kb-mobile`** là mảng mobile: kiến thức chung (`co/`) và mọi dự án mobile (`prj/<slug>/`).
  Mảng khác (phòng ban khác) sau này có instance riêng trong cùng namespace.
- **Chưa phân quyền.** Endpoint đang mở, chưa có Access. Bật Cloudflare Access với Google, chỉ cho
  `@astraler.com`, để sau khi test xong. Địa chỉ `….search.ai.cloudflare.com` đã tắt ngày 2026-11-13.
- **Mọi tài liệu bắt buộc có version.** Tài liệu cũ chưa có thì gán 1.0.
- **Anh Thiện tự kéo tài liệu về và nạp** (Confluence, Jira, PDF, markdown), cùng Claude, trong
  `astraler-pm-knowledge-base: ai-search/`. Không viết bộ đồng bộ tự động.
- Có thêm mục lục (`_map.md`) và bảng thuật ngữ của công ty (`co/_glossary.md`), kiểu wiki.

## Cấu trúc

| Thứ | Ở đâu |
|---|---|
| Cấu hình đích, 5 trường metadata | `astraler-pm-knowledge-base: ai-search/brief.yaml` |
| Cây key (đường dẫn trên AI Search) | `astraler-pm-knowledge-base: ai-search/kb-mobile/`, sinh ra bằng script, không sửa tay |
| Mã ngắn cho thư mục SPARK | `astraler-pm-knowledge-base: ai-search/slugs.yaml` |
| Quy tắc biên tập, chia file, version | `astraler-pm-knowledge-base: ai-search/rules.md` |
| Lô tài liệu: manifest, tóm tắt, chỗ mơ hồ | `astraler-pm-knowledge-base: ai-search/batches/<lô>/` |
| Cách làm (giới hạn, API, quy trình) | plugin astraler-knowledge: skill `/astraler-knowledge-ingest`, script ở `ingest/scripts/` |

5 trường metadata: `version` (text), `is_latest` (boolean), `status` (text), `platform` (text),
`doc_date` (datetime). Phạm vi, dự án và loại tài liệu nằm trong đường dẫn, không tốn trường.

## Ba lý do của v3, giờ thế nào

1. **Tài liệu dự án lấn chỗ kết quả của playbook:** lọc theo khoảng `folder` (`prj/spark/`, `co/pm/`)
   chạy trước khi truy xuất. Tool `search` của MCP có sẵn nhận `filters` (đã kiểm `tools/list` ngày
   2026-11-13), nên client gọi được bộ lọc trực tiếp.
2. **Sync xoá nhầm:** không còn sync xoá tự động. Mỗi lô chỉ đụng key của mình. Muốn xoá thì hỏi anh
   Thiện, và chỉ xoá trong nhánh của lô đó.
3. **Quyền đọc:** chưa làm. App nào cần bảo mật thì để ở instance riêng.

## Dự án: từ thư mục dự án lên kho

```mermaid
flowchart LR
  A[PM viết tài liệu trong thư mục dự án<br/>bằng plugin astra-mobile-method] --> B[/astra-mobile-project-knowledge update<br/>card, quyết định, điểm mở/]
  B --> C[/astra-mobile-project-knowledge push<br/>= knowledge.py export/]
  C --> D[knowledge-outbox/&lt;slug&gt;-&lt;ngày&gt;/<br/>files/ + manifest.csv]
  D --> E[anh Thiện chép vào<br/>knowledge/ai-search/sources/ + batches/]
  E --> F[tóm tắt, chia file, duyệt<br/>skill astra-mobile-knowledge-ingest]
  F --> G[(kb-mobile: prj/&lt;slug&gt;/)]
```

Không còn Worker riêng cho từng dự án, không còn bước Tech lead tạo instance, không còn khoá đọc của dự án.
`export` đặt second brain ở `prj/<slug>/kn/`, tài liệu nguồn ở `prj/<slug>/src/`. Tài liệu chuẩn (PRD,
bet…) được dời vào cây SPARK khi chuẩn bị lô.

## Worker đứng trước AI Search (anh Thiện chốt 2026-11-13)

Theo tài liệu "AI Search kết hợp Workers RAG": AI Search lo nạp, chunk, embedding, tìm kiếm; một Worker
(`workers/knowledge-gateway/`, tên `astra-knowledge`) là cửa MCP duy nhất cho client. Public endpoint và MCP có sẵn
của AI Search **đã tắt** (2026-11-13); Worker gọi AI Search qua binding `ai_search_namespaces` (namespace `astraler`).

- **Giữ đúng tên tool của kho cũ**, nên cut-over plugin chỉ là đổi URL:
  - `search_knowledge` (thêm `scope`, `include_old_versions`): mỗi tài liệu tối đa 2 kết quả;
  - `get_section`: một item theo key;
  - `get_document`: mọi phần của tài liệu, theo thứ tự;
  - `list_documents`: kèm version, status, ngày.
- **Client tự viết câu trả lời** (Claude, Codex): Worker không gọi LLM, chỉ tốn phí search.
- **Đăng nhập:** khoá team (Bearer, hoặc OAuth qua trang `/authorize`), Keychain `astra-knowledge-api-key`.
  Cloudflare Access sau.
- **Đang chạy ở** `https://knowledge.astraler.com/mcp` (custom domain, anh duyệt 2026-11-13); bản workers.dev
  `https://astra-knowledge.minhuyendo.workers.dev/mcp` vẫn bật để thử. OAuth (`/.well-known/oauth-authorization-server`,
  `/authorize`) chạy, nên PM đăng nhập qua `/mcp` được.
- **Reranking** (`bge-reranker-base`) đã thử và làm kém đi, nên để tắt.

### Eval 2026-11-13 (`eval41.py`, nay ở `ingest/scripts/` của plugin astraler-knowledge; 41 câu của kho cũ)

| Mức | Kho cũ (D1 + bge-m3) | AI Search lần đầu | Sau khi sửa cách soạn |
|---|---|---|---|
| Đúng tài liệu ở vị trí 1 | 90% | 79% | 84% (tiếng Anh 90%, tiếng Việt 76%) |
| Đúng tài liệu trong top 5 | 100% | 97% | 100% |
| Đúng mục ở vị trí 1 | 78% | 53% | 76% |
| Đúng mục trong top 5 | 95% | 68% | 92% |

**Sửa cách soạn gồm:**
- tóm tắt chỉ ở phần 1;
- tiêu đề phần ghi đủ mọi mục và mục con;
- xlsx tách theo sheet;
- Worker bỏ `_map.md` khỏi kết quả và giới hạn 2 kết quả mỗi tài liệu.

**Đã thử nhưng không giúp:**
- reranking: kém đi;
- `bge-m3` chunk 512: đúng tài liệu ở vị trí 1 chỉ 68%, instance thử đã xoá;
- chế độ từ khoá `or`: không đổi.

**Còn trượt:** câu ICE (Bet Quality Bar đứng trên Bets and Roadmapping) và vài câu tiếng Việt ngắn. Bộ 6 câu thật:
5/6 đúng tài liệu ở vị trí 1, 3/6 đúng mục ở vị trí 1, 5/6 trong top 2.

**2026-11-14:** eval41 trước đó chỉ tính 38 câu: nó tra tên tài liệu theo tên file gốc, nên "Experiments Template"
và "Bet Quality Bar" (file `standards/<type>/*.md`) không khớp. Sửa xong thì tính đủ 41 câu: đúng tài liệu ở vị trí 1
**88%** (en 91%, vi 83%), top 5 100%; đúng mục ở vị trí 1 **78%**, top 5 90%. Bộ 10 câu (`eval/questions.yaml`):
7/10 đúng tài liệu ở vị trí 1, 5/10 đúng mục.
- **Q-008** (thí nghiệm paywall Android lưu ở đâu): đáp án nằm ở phần 11 (*Where does it go?*). Phần này có trong
  index nhưng không vào top 8, kể cả khi lọc `scope: co/pm/std/`: nó là danh sách 22 dòng cho mọi thư mục, nên dòng
  Android paywall bị loãng. Đứng trên là Paywall Experiment Analysis.
- **ICE** (Q-005, en-07, vi-04): công thức nằm ở phần 4 của Bets and Roadmapping (*Example bet format*, mục
  "ICE Score"), nhưng tiêu đề phần không có chữ ICE nên phần 4 không vào top 8. Bet Quality Bar, check chặn số 7,
  chép lại đúng công thức đó.
- st-01: hai phần của Experiments Template tên là "Mở đầu", nên không khớp mục "Hypothesis".
- **Đã nạp 2026-11-14** (anh giao em tự quyết). Bản 1.2 được thay thẳng vì còn `review`; quy tắc version giờ chỉ
  lưu trữ bản `final`. Q-008: đoạn đúng lên điểm 0.431 → 0.447 nhưng vẫn đứng thứ 4, sau Paywall Experiment Analysis
  (0.52), nên vẫn là câu trượt. Câu ICE: bỏ kỳ vọng sai, vì check chặn 7 của Bet Quality Bar chép nguyên công thức,
  nên cả hai tài liệu đều được tính đúng. Kết quả: eval41 đúng tài liệu ở vị trí 1 **93%**, đúng mục ở vị trí 1
  **83%** (kho cũ 90% / 78%); bộ 10 câu 8/10 và 6/10.
- Nội dung bản sửa: Mobile project document structure v1.3 tách *Lưu ở đâu* theo
  thư mục cấp 1, nên phần 4. Data & Insights đứng riêng; Bets and Roadmapping phần 4 mang "ICE Score" trong tiêu đề
  (cột `tu_khoa` của manifest). prepare.py cũng thôi để frontmatter và H1 dính vào phần 1.

## Chuyển đổi (cut-over): plugin PM đã chuyển ngày 2026-11-14

Anh Thiện quyết định tách hẳn phần kho khỏi astra-mobile-method. Builder của plugin astraler-knowledge đã xác nhận
plugin đủ chức năng (commit `6f05aa6`).
- **astra-mobile-method:** đã gỡ 3 skill kho, agent keeper, `project-knowledge/` (`knowledge.py`), `knowledge-ingest/`
  và MCP `astra-mobile-knowledge` trong `.mcp.json`. Các skill còn lại trỏ sang `astraler-knowledge`,
  `/astraler-knowledge-search` và `/astraler-knowledge-project`. PM cài plugin **astraler-knowledge** cạnh plugin này.
- **Dữ liệu** (`knowledge/`, gồm `ai-search/`) chuyển về repo **astraler-pm-knowledge-base** ngày 2026-11-14, giữ
  lịch sử; repo đó theo dõi upstream và chuẩn bị lô (`/pm-knowledge-update`). Worker `workers/knowledge-gateway/`
  tạm ở lại astra-mobile-method.
- **Plugin team `astra-mobile-team`: đã bỏ ngày 2026-11-14** (anh Thiện quyết). Dev, designer, QA cài plugin
  astraler-knowledge rồi dùng `/astraler-knowledge-search`.
- Code Worker kho cũ (`knowledge/worker/`) đã gỡ (còn trong lịch sử git); `workers/project-knowledge/` đóng băng.

## Thứ tự làm

1. ~~Ghi 5 trường metadata, đẩy lô `upstream-76c074e` (144 file) và `_map.md`.~~ Xong 2026-11-13.
2. ~~Dựng Worker `astra-knowledge` trên workers.dev, chạy eval.~~ Xong 2026-11-13: 6 câu mới 5/6, eval41 như bảng trên.
3. Sửa ba nhóm câu trượt (xlsx theo sheet, câu ICE, câu ngắn), chạy lại eval41.
4. Chạy thử trọn luồng dự án với Lumo (dự án giả): `push` → lô → đẩy lên `prj/lumo/`.
5. ~~Cut-over plugin PM (mục trên).~~ Xong 2026-11-14, trước bước 4.
6. Spark: chỉ đọc `kb/` và space SPARK, xuất lô, nạp vào `prj/spark/`.
7. Bật Access.
