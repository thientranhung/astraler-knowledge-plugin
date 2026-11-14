> **Đã thay (2026-11-12):** thiết kế "một Worker chung, mỗi dự án một ngăn" trong file này không còn dùng. Bản hiện hành: [kb-api-v3.md](kb-api-v3.md), mỗi dự án một KB riêng (KB Prj), KB PM giữ riêng.

# Ai cài gì, ai vận hành gì: bản nháp 1

Ngày 2026-11-12. Theo ý anh Thiện: ba thư mục (`kb/`, gói PM, gói client). claude.ai chỉ dùng MCP, không làm gói riêng.

## Ba thư mục

```
astraler-mobile-pm/                  (repo hiện tại)
├── kb/                              HẠ TẦNG KB (giữ tên kb/)
│   ├── worker/                      một Worker: KB công ty, KB dự án, hàng câu hỏi, bảng quyền
│   ├── company/                     đẩy KB công ty (sync từ repo anh Hùng), bộ câu hỏi đo
│   └── admin/                       thêm dự án, cấp quyền theo email
│
├── plugins/
│   ├── astraler-mobile-pm/          GÓI CHO PM
│   │   ├── skills/                  41 skill hiện có + astra-mobile-project-kb (soạn, duyệt, đẩy KB dự án)
│   │   ├── agents/kb-keeper.md      agent giữ KB dự án
│   │   ├── kb-template/             mẫu master: kb.yaml, các sổ rỗng, script hash theo mục
│   │   └── hooks/, astraler-pm-server/
│   │
│   └── astraler-mobile-team/        GÓI CHO ĐỘI DỰ ÁN (client)
│       ├── .mcp.json                khai sẵn MCP của KB
│       └── skills/astra-mobile-ask/     hỏi KB; không có đáp án thì chuyển cho PM
│
└── docs/
```

Gói client rất mỏng. Người nào chỉ muốn dùng MCP (kể cả trên claude.ai) thì không cần cài gói này.

## Các actor

| Actor | Là ai | Cài một lần | Việc hằng ngày |
|---|---|---|---|
| Quản trị KB, kiêm người giữ KB công ty | Anh Thiện | Deploy Worker lên Cloudflare công ty; bật đăng nhập Google `@astraler.com` | Kéo tài liệu từ Confluence về để cập nhật KB công ty; thêm dự án mới, cấp quyền theo email, deploy khi sửa code, chạy bộ đo |
| Owner tổ chức Claude | Người giữ quyền Owner của Astraler trên Claude | Thêm MCP của KB làm connector cho cả tổ chức | Không |
| PM | PM từng app | Cài plugin `astraler-mobile-pm`; đăng nhập KB | Viết tài liệu trong `docs/`; cho agent cập nhật `kb/`; duyệt; đẩy lên; trả lời câu hỏi của đội |
| Đội dự án | Dev mobile, designer, backend, QA | Cài plugin `astraler-mobile-team`, hoặc chỉ thêm MCP; đăng nhập Google | Hỏi KB; câu chưa có đáp án tự chuyển cho PM |

## Mỗi actor chạm vào đâu

```mermaid
flowchart LR
  ADMIN["Quản trị KB"] -->|deploy, cấp quyền| W["Worker chung<br/>Cloudflare công ty"]
  ADMIN -->|kéo tài liệu| CONF["Confluence + repo upstream"] -->|sync| W
  OWNER["Owner Claude"] -->|thêm connector| ORG["Tổ chức Claude"]
  PM["PM"] -->|plugin PM| PRJ["Thư mục dự án<br/>docs/ + kb/"] -->|đẩy| W
  TEAM["Đội dự án"] -->|plugin team hoặc MCP| W
  W -->|câu chưa có đáp án| PM
```

## Một dự án mới bắt đầu thế nào

1. Quản trị KB thêm dự án vào bảng quyền: tên app, email PM (được ghi), email đội (được đọc).
2. PM chạy `/astra-mobile-project-kb init` trong thư mục dự án. Lệnh này tạo `kb/` theo mẫu master.
3. Agent giữ KB đọc `docs/`, soạn card và danh sách mâu thuẫn. PM duyệt.
4. PM chạy `/astra-mobile-project-kb push`. Phần đã đổi được đẩy lên Worker.
5. Đội dự án cài gói team (hoặc MCP), đăng nhập Google, bắt đầu hỏi.
6. Câu chưa có đáp án vào hàng chờ. PM trả lời, duyệt, đẩy lên.

## Đã chốt (anh Thiện, 2026-11-12)

- Thư mục hạ tầng giữ tên `kb/`.
- Gói client tên `astraler-mobile-team`.
- Anh Thiện là quản trị KB và là người giữ KB công ty: kéo tài liệu Confluence về để cập nhật.
- claude.ai chỉ dùng MCP, không làm gói riêng.

## Còn mở

- KB công ty hiện sync từ repo của anh Hùng. Muốn kéo thẳng từ Confluence thì cần thêm bộ đọc Confluence (chỉ đọc) vào script sync.
- Ai là Owner tổ chức Claude của Astraler, để thêm MCP của KB cho cả tổ chức.
- Gói client khai MCP trong `.mcp.json`, khác với gói PM (PM cài MCP một lần cho cả máy). PM không nên cài cả hai gói.
- Cowork: bốn điểm cần thử thật, xem [dong-goi-4-moi-truong.md](dong-goi-4-moi-truong.md).
