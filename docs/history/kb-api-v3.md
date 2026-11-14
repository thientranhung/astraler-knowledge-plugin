> **Đã bị thay (2026-11-13)** bởi [`mot-kho-kien-thuc.md`](mot-kho-kien-thuc.md): một kho kiến thức Astraler trên
> Cloudflare AI Search; không còn Worker riêng cho từng dự án. Giữ file này làm lịch sử, và cho staging Lumo đang dùng hợp đồng này.

# KB API v3: mỗi dự án một KB riêng (thay v2)

Ngày 2026-11-12. Thay bản v2 (một Worker chung, mỗi dự án một ngăn; đã xoá khỏi repo, còn trong lịch sử git) theo chỉ đạo của anh Thiện. Phiên `astraler-mobile-pm` viết; phiên `astraler-pm-knowledge-base` hiện thực; phiên `astraler-mobile-team` dùng phía đọc. Sửa hợp đồng thì sửa file này trước.

## Hai loại KB

**Tên gọi (anh Thiện, 2026-11-12):** **KB PM** là kiến thức của PM (CPO, Data, playbook), MCP `astraler-pm-kb`. **KB Prj** là kiến thức của một dự án, MCP `astraler-<project>-kb` (ví dụ `astraler-lumo-kb`). PM dùng KB PM và bộ skill của plugin `astraler-mobile-pm` để làm tài liệu, phân tích, feature, taxonomy, rồi đẩy kết quả lên KB Prj.

| | KB PM (`astraler-pm-kb`) | KB dự án (`astraler-<slug>-kb`) |
|---|---|---|
| Chứa | Triết lý, playbook, tài liệu CPO, cách đọc dữ liệu. Nhỏ, chọn lọc, ít đổi | Kiến thức một app: PRD, card, quyết định, điểm mở, taxonomy... Lớn, đổi liên tục |
| Ví dụ câu hỏi | "Số Amplitude này đọc thế nào?" | "Vừa rồi taxonomy nâng cấp gì?" |
| Ai ghi | Quản trị KB, qua `/kb-update` (repo KB) | PM của dự án, qua `/astra-mobile-project-kb push` |
| Ai đọc | Mọi người | Đội của dự án đó |
| Địa chỉ | `https://pm.kb.astraler.com` (giữ nguyên) | `https://<slug>.kb.astraler.com` |

Cùng một code Worker. Mỗi KB một file `instances/<slug>.jsonc` với D1, Vectorize, R2, KV và key riêng. Không có cột `project`, không có ngăn, không có tool tìm hai nơi một lần. KB PM không đổi gì.

Lý do kỹ thuật: probe trên staging (2026-11-12) cho thấy truy vấn Vectorize không nêu namespace vẫn quét vector có namespace. Dồn chung thì vector dự án chiếm chỗ kết quả của KB PM khi dự án lớn.

## Người dùng nạp MCP nào

- Mọi người: MCP `astraler-pm-kb`.
- Ai làm dự án nào: thêm MCP `astraler-<slug>-kb` của dự án đó.
- Skill dạy dùng từng MCP: câu hỏi về app thì hỏi KB dự án; câu hỏi về cách làm thì hỏi KB PM; mỗi câu trả lời ghi rõ lấy từ KB nào.

## Tool (giống nhau trên mọi KB)

`search_knowledge`, `get_section`, `get_document`, `list_documents`: như hiện tại. Mô tả tool nói KB này chứa gì (lấy từ biến `KB_DESCRIPTION` của instance).

Kết quả của KB dự án có thêm `kind` (`card` | `ledger` | `source` | `warning` | `changelog`), `maturity` (`draft` | `review` | `final` | `superseded` | `unknown`), `read` (chỉ với `source`), và `warnings` ở mức phản hồi (issue đang mở khớp câu hỏi). KB PM trả các trường đó là null.

Chỉ KB dự án (instance có `KB_KIND = "project"`):

| Tool | Tham số | Hành vi |
|---|---|---|
| `ask_pm` | `question`, `context?` | Ghi hàng chờ; `asked_by` = danh tính phiên đăng nhập. Trả id |
| `recent_changes` | `since?` (ngày ISO, mặc định 14 ngày trước), `limit?` | Tài liệu và mục đổi từ `since`, mới nhất trước, mỗi dòng có ngày, `path`, `heading_path`, `kind`, `maturity`, `change` (`added` / `changed` / `removed`). Kèm các mục của `kb/CHANGELOG.md` trong khoảng đó, vì đó là lời PM giải thích thay đổi |

`recent_changes` lấy dữ liệu từ hai nơi: Worker ghi `changed_at` cho mỗi mục khi `content_hash` đổi (và ghi mục bị xoá); PM đẩy `kb/CHANGELOG.md` với `kind = changelog`, mỗi bản là một tiêu đề `## <kb_version> · <ngày>`.

## Ghi: PM đẩy second brain

Xác thực: `Authorization: Bearer <token ghi>`. Quản trị KB cấp bằng `admin.mjs token issue <label>` trên instance của dự án; PM giữ trong Keychain `astraler-kb-<slug>-token`. `API_KEY` của instance chỉ dành cho quản trị.

| Route | Thân | Kết quả |
|---|---|---|
| `GET /docs` | | `[{path, file_hash, kind, maturity, read}]` |
| `POST /ingest-doc` | `{path, content, kind, maturity, read?, file_hash}` | `file_hash` là hash của `kb.py`; Worker lưu nguyên và dùng để so |
| `POST /delete-doc` | `{path}` | |
| `GET /questions?status=open` | | hàng câu hỏi |
| `POST /questions/:id` | `{status, answer_ref}` | PM đóng câu hỏi |

Trên KB PM các route này giữ nguyên như hôm nay (sync bằng `API_KEY`); không có `/questions`.

`kb.yaml` của dự án: `publish: {url: https://<slug>.kb.astraler.com}`.

## Đăng nhập đọc

KB Prj được nhiều loại client đọc: Claude Code, claude.ai, Cowork, và công cụ của designer (Figma) hay AI khác qua MCP. Vì vậy Worker nhận **hai cách**:

1. **Trang nhập key** (`/authorize`, như KB PM hiện nay): client hỗ trợ OAuth mở trang này, người dùng dán key đọc của KB Prj một lần.
2. **Header cố định** `Authorization: Bearer <key đọc>` trên `/mcp`: cho client chỉ cấu hình được header, không chạy được luồng OAuth.

Key đọc khác token ghi của PM, do quản trị KB cấp (`admin.mjs token issue <label> read`), thu hồi được. Figma và Claude Design hỗ trợ cách nào thì chưa kiểm; kiểm khi thử thật.


**Chưa chốt (anh Thiện):** khoá đọc riêng mỗi KB dự án (dán một lần qua trang `/authorize`), hay đăng nhập email `@astraler.com` qua Cloudflare Access. Code giữ trang `/authorize` hiện tại, nhận `API_KEY` của instance hoặc một token đọc do quản trị cấp; Access làm sau mà không đổi tool.

## Bỏ so với v2

Migration project/members, route `/p/:slug/*`, `list_projects`, tham số `project`/`scope`, `tier`, lỗi `project_required`/`not_member`/`unknown_project`, Access ở bước này.

## Kiểm thử: dự án giả Lumo

Instance thử: `astraler-lumo-kb-staging` (`KB_KIND = "project"`), xem mục "Hiện thực và kiểm thử".

1. Đẩy Lumo, đẩy lại: 0 tài liệu gửi đi.
2. Hỏi "dùng thử mấy ngày?": thấy cả 7 và 3 ngày, có cảnh báo mâu thuẫn.
3. Sửa §2 của `prd-tong.md`, cập nhật, đẩy: `recent_changes` trả đúng mục đó và mục CHANGELOG mới.
4. `ask_pm` hiện ở `GET /questions`; `kb.py pull-questions` kéo về; PM trả lời, đẩy lại: câu hỏi đóng.
5. KB PM (`pm.kb.astraler.com`) không đổi gì: sync dry-run 0 thay đổi, eval giữ điểm.

## Thứ tự phát hành

1. Repo KB: code + test cục bộ.
2. Deploy lên staging (Lumo), chạy 5 điểm.
3. Anh Thiện duyệt: tạo instance thật cho dự án đầu tiên, deploy code mới lên `pm.kb.astraler.com` (chỉ khi code đổi phần dùng chung).
4. Skill hai plugin dùng tool mới; phát hành plugin.

## Hiện thực và kiểm thử (2026-11-12)

Code KB Prj: `kb-prj/` của repo này (phiên KB port, 19 test). KB PM giữ Worker riêng trong repo `astraler-pm-knowledge-base`; hai bên **không** chung code. Bước 3 của thứ tự phát hành chỉ còn "tạo instance cho dự án đầu tiên".

Khác bản hợp đồng ở trên, đã chấp nhận:

1. Bốn tool chung không trả cùng dạng: KB PM trả text có `file_path`; KB Prj trả JSON `{results: [{kind, maturity, read?, source: {path, heading_path, section_id}, doc_title, snippet, score}], warnings, took_ms}`. Tham số tìm kiếm là `q`. Skill phải đọc được cả hai.
2. `recent_changes` trả `{since, changes: [{at, path, heading_path, kind, maturity, change}], changelog: [{version, date, path, heading_path, body}]}`. Thời gian theo UTC. Worker dùng bảng `changes` (có cả mục bị xoá) thay cho cột `changed_at`; so mục theo tiêu đề, nên chèn một mục mới không làm các mục sau bị báo "added".
3. Đăng nhập đọc: khoá trước, email sau (anh Thiện chốt). `API_KEY` của instance cũng đăng nhập đọc được, với tên `admin`.
4. Biến `KB_NAME`; không có ảnh (`/ingest-image`); chỉ nhận `.md`; `maturity` mặc định `unknown`; cùng hash mà đổi `kind`/`maturity`/`read` thì `skipped` + `metadata_updated: true`.

**Staging Lumo** (`astraler-lumo-kb-staging`, workers.dev, tài nguyên riêng, Vectorize và Workers AI thật). Đạt cả 5 điểm:

| # | Kiểm | Kết quả |
|---|---|---|
| 1 | Đẩy, đẩy lại | 10 tài liệu, rồi 0 |
| 2 | Hỏi qua MCP (header khoá đọc) "dùng thử miễn phí mấy ngày" | Ra cả 3 ngày (`prd-mobile`, draft) và 7 ngày (`prd-tong`, review), card `goi-tra-phi`, và cảnh báo I-001 |
| 3 | Sửa §2 `prd-tong`, thêm bản 0.1.1 vào CHANGELOG, đẩy | `recent_changes` trả đúng "2. Gói trả phí" `changed` và bản 0.1.1 |
| 4 | `ask_pm` → `kb.py pull-questions` → PM trả lời A-001 → đẩy | Q-001 với `asked_by = lumo-dev-team`; câu hỏi được đóng |
| 5 | KB PM | Không đụng tới |

Lỗi chỉ thấy khi chạy thật, đã sửa: Cloudflare chặn User-Agent mặc định `Python-urllib` (lỗi 1010); `kb.py` giờ gửi `astraler-kb.py/1`.

Chưa kiểm: luồng dán khoá qua trang `/authorize` (OAuth), Figma và Claude Design có nhận header cố định không.
