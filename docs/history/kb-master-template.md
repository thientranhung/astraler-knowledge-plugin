> **Đã thay (2026-11-12):** thiết kế "một Worker chung, mỗi dự án một ngăn" trong file này không còn dùng. Bản hiện hành: [kb-api-v3.md](kb-api-v3.md), mỗi dự án một KB riêng (KB Prj), KB PM giữ riêng.

# Mẫu master cho KB dự án: bản nháp 1

Ngày 2026-11-12. Mẫu này lấy `kb/` của Spark làm gốc, theo quyết định của anh Thiện, và sửa 10 điểm mà phiên Spark tự nêu. Nó là phần "nửa soạn" của KB Prj, xem [kb-api-v3.md](kb-api-v3.md).

Đây là bản nháp để duyệt. Chưa có file nào trong plugin hay trong thư mục Spark bị đổi.

## Giữ nguyên từ Spark

- Card theo chủ đề, một ý một dòng, mỗi card dẫn nguồn tới file và mục.
- `index.md` ghi nguồn nào đã nạp và nạp tới đâu ("mức đã nạp" từng mục).
- `issues.md` ghi mâu thuẫn giữa các nguồn. Agent không tự sửa nguồn và không chọn bên.
- Không có card thì trả lời "KB chưa có" và ghi lại câu hỏi.
- Bảy nguyên tắc cứng của agent giữ KB.

## Cấu trúc

```
kb/
  kb.yaml         cấu hình: dự án, thư mục nguồn, ngôn ngữ gốc, phần không nạp
  README.md       quy ước, sinh từ mẫu này
  index.md        nguồn đã nạp: file, trạng thái, hash, mức đã nạp
  cards/          tóm lược theo chủ đề
  decisions.md    đã chốt gì, ai chốt, ngày, lý do, phương án bị bỏ
  open.md         điểm chưa chốt: ai chốt, hạn, giá trị tạm, mã Jira
  answers.md      câu trả lời của PM cho đội
  questions.md    câu hỏi KB chưa trả lời được (thay gaps.md)
  issues.md       lỗi và mâu thuẫn trong nguồn
  CHANGELOG.md    thay đổi giữa các phiên bản KB
```

## `kb.yaml`

```yaml
project: spark
kb_version: 0.3.0            # trục phiên bản duy nhất của cả KB
canonical_lang: vi
sources:
  - path: docs/v3
    exclude: [prototype, img, "ban-giao-*"]
translations:
  - lang: en
    path: docs/v3/en          # bản dịch của bản gốc, không nạp thành nguồn
never_ingest: [build output, secrets, archived, real user data]
```

Phần riêng của Spark (đường dẫn, danh sách loại trừ, tên người) nằm ở đây, không nằm trong quy ước.

## Độ chín

Lưu bằng mã tiếng Anh, hiển thị bằng tiếng Việt.

| Mã | Hiển thị | Nghĩa |
|---|---|---|
| `draft` | nháp | Còn đổi |
| `review` | gửi duyệt | Đang chờ quyết |
| `final` | chốt | Làm theo được |
| `superseded` | đã thay thế | Có bản mới |
| `unknown` | không rõ | Nguồn không ghi, hoặc ghi một trạng thái lạ |

- Trạng thái lạ của nguồn (ví dụ "kế hoạch đã phân công") thành `unknown`, kèm nguyên văn trong `source_status`.
- Card lấy độ chín thấp nhất trong các nguồn của nó.
- Một dòng trong card có thể chín hơn card, bằng hậu tố máy đọc được: `[final 2026-11-05 · prd-tong.md §9]`.
- "Tạm" không còn là độ chín. Số tạm chuyển sang `open.md`, và dòng trong card ghi `[open O-012]`.

## Card

```yaml
id: coin-and-iap
topic: coin, gói, thanh toán
status: review
updated: 2026-11-12
sources:
  - file: docs/v3/prd-tong.md
    section: "§2"
    hash: 3f1c9a0b77de        # hash của riêng mục §2
```

- **Hash theo mục, không theo file.** Mục là phần từ một tiêu đề tới tiêu đề kế cùng cấp. Sửa mục §7 thì chỉ card dẫn §7 bị đánh dấu xem lại.
- Mỗi mục dẫn một dòng `sources` riêng. Không gộp "§2, §5" vào một dòng.
- Card không mang phiên bản riêng, chỉ có ngày `updated`.

## Sổ quyết định, điểm mở, câu trả lời, câu hỏi

Mỗi sổ là một bảng. Mã là cố định, không đánh số lại, không xoá dòng.

| Sổ | Mã | Cột |
|---|---|---|
| `open.md` | O-001 | câu hỏi, giá trị tạm, đề xuất trong nguồn, người chốt, hạn, Jira, nguồn, trạng thái (`open` / `decided → D-…`) |
| `decisions.md` | D-001 | quyết định, người chốt, ngày, lý do, phương án bị bỏ, Jira, nguồn, thay cho (D-… cũ) |
| `answers.md` | A-001 | câu hỏi, câu trả lời, người duyệt, ngày, mục nguồn kèm hash, trạng thái (`current` / `needs review`) |
| `questions.md` | Q-001 | ngày, người hỏi, kênh (Slack / MCP / phiên PM), câu hỏi, vì sao chưa trả lời, trạng thái (`open` / `answered → A-…` / `ingested`) |
| `issues.md` | I-001 | nguồn, vấn đề, mức, trạng thái (`open` / `fixed` / `accepted`), người xử lý |

- Điểm mở được chốt thì giữ dòng trong `open.md`, đổi trạng thái sang `decided → D-014`, và thêm dòng mới ở `decisions.md`.
- Câu trả lời gắn vào mục nguồn kèm hash. Mục đó đổi thì câu trả lời thành `needs review`.

## Hai ngôn ngữ

- Một bản là gốc (`canonical_lang`). Chỉ bản gốc được nạp.
- Bản dịch được khai trong `translations`. Agent chỉ kiểm bản dịch có lệch bản gốc không, và ghi vào `issues.md`.

## Xuất bản lên Cloudflare

| Đẩy lên | Giữ ở máy |
|---|---|
| card, `decisions.md`, `open.md`, `answers.md`, tài liệu gốc (bản gốc) | `inbox/`, bản dịch, `CHANGELOG.md`, mọi thứ trong `never_ingest` |
| `issues.md` đang `open`, dùng làm cảnh báo khi trả lời | cột người hỏi trong `questions.md` |

PM chạy một lệnh. Script so hash từng mục, chỉ đẩy phần đã đổi, xoá phần đã mất.

## Việc cần làm ở Spark để khớp mẫu

Các việc này sửa file trong `kb/` của Spark, nên phiên Spark làm sau khi anh Thiện duyệt.

1. Thêm `kb.yaml`; bỏ `origin` và `kb_version` khỏi card.
2. Đổi nhãn trạng thái sang mã tiếng Anh; `tạm` thành điểm mở.
3. Tách card `open-decisions` thành `open.md`; tạo `decisions.md` từ các dòng "chốt ngày…" đã gom tay.
4. Tách `sources` theo từng mục và tính lại hash theo mục.
5. Đổi `gaps.md` thành `questions.md`; thêm cột trạng thái cho `issues.md` và sửa số thứ tự.
6. Thống nhất phiên bản: `index.md` đang ghi 0.2.0, `CHANGELOG.md` ghi 0.2.1.
7. Chạy agent giữ KB một vòng thật trước khi đóng gói thành mẫu. `CHANGELOG.md` của Spark ghi agent chưa được chạy thử.

## Còn mở

- Cách tính hash mục cần một script chung, để agent và script đẩy ra cùng một giá trị. Script này nằm trong plugin.
- Mã mục "§2" phụ thuộc cách đánh số của tài liệu. Tài liệu không đánh số thì dùng nguyên văn tiêu đề.
