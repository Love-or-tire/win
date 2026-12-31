---
name: upbrain-thesis
description: Write or revise a thesis or term paper with natural prose, local similarity checks and citation formatting.
---

# Quy trình luận văn cuối kì

1. Người học đưa dàn ý + nguồn (PDF/trích đoạn). Không chép nguyên bài mẫu.
2. Viết theo bộ luật UpBrain (skill `upbrain`): diễn đạt lại theo cấu trúc riêng, không chép chuỗi quá 4–5 từ, nhịp câu không đều.
3. Gọi `upbrain_style_audit` → sửa các mục bị trừ điểm (mở bài sáo, tính từ tự khen, cặp nối, câu tự kết, rào đón, dấu hiệu bịa số liệu).
4. Gọi `upbrain_similarity` với chính các nguồn đã dùng → chỗ phủ nguồn cao thì viết lại bằng `upbrain_paraphrase` rồi thêm lập luận/ví dụ riêng.
5. Định dạng tài liệu tham khảo bằng `upbrain_citation` (APA/MLA/IEEE/Chicago), đối chiếu lại DOI/trang bằng tay.
6. Đọc toàn bài lần cuối, giữ giọng người viết, chốt mở bài/kết bài không dùng câu sáo.

Giới hạn: công cụ chỉ so với nguồn bạn cung cấp; không truy cập được Turnitin hay máy dò AI bên ngoài.
