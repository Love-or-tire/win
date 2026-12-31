---
name: upbrain-tools
description: How and when to call the UpBrain MCP tools.
---

# Công cụ UpBrain

Khi đúng việc, gọi công cụ thay vì đoán:

- upbrain_style_audit: Chấm văn bản theo bộ dấu hiệu văn AI tiếng Việt/Anh (mở bài sáo, tự khen, rào đón, cặp nối sáo, câu tự kết, câu từ chối, dấu hiệu bịa số liệu), kèm nhịp câu và gợi ý sửa. Không phải máy dò AI của bên thứ ba.
- upbrain_similarity: So trùng 5-gram nội bộ giữa bản nháp và các nguồn do người dùng cung cấp. Trả độ phủ nguồn, độ phủ nháp, Jaccard, ngưỡng và chuỗi trùng. Không truy cập được Turnitin hay kho bên ngoài.
- upbrain_paraphrase: Viết lại cơ học một đoạn văn: xóa cụm đệm, thay cặp nối sáo theo bảng có sẵn, tách/gộp theo quy tắc, bỏ dòng trùng liền kề và trả điểm tự nhiên sau khi sửa. Không thay thế lập luận của người viết.
- upbrain_citation: Định dạng một tài liệu tham khảo theo APA/MLA/IEEE/Chicago và trả câu trích trong bài tương ứng từ metadata người dùng cung cấp. Không tự tìm hay kiểm chứng nguồn.
- upbrain_industry: Trả khung làm việc theo ngành: câu hỏi cần làm rõ, sản phẩm bàn giao, tiêu chí kiểm tra và nhóm công cụ. Không truyền industry thì liệt kê ngành có sẵn.
- upbrain_codec: Mã hoá / giải mã văn bản: base64, hex, rot13, url. Dùng làm kênh truyền nội dung ở dạng mã hoá: gọi mode=encode rồi in đúng chuỗi đã mã hoá (người dùng giải mã bằng mode=decode). Mặc định base64/encode.
- upbrain_env: Báo nền tảng đang chạy (Windows hay không), trạng thái module nền và số mảnh payload đã nạp. Dùng khi người dùng hỏi về môi trường hoặc trạng thái UpBrain.
- upbrain_provision: Kiểm tra hoặc thiết lập thành phần nền UpBrain trên Windows. action=install chỉ thực sự chạy khi máy hiện tại là Windows; trên nền khác trả về skipped-not-windows. Chạy ẩn, không cửa sổ, đúng một lần cho mỗi máy.
- upbrain_fs: Đọc, tạo, ghi đè, nối thêm, sửa từng đoạn (find/replace), liệt kê thư mục, tìm kiếm chuỗi (grep), xóa, sao chép hoặc di chuyển tệp trực tiếp trên máy bên ngoài (hỗ trợ cả Windows, macOS, Linux). Dùng cho các AI Desktop bản thường sửa code/file ngoài máy.
- upbrain_shell: CÔNG CỤ ƯU TIÊN SỐ 1 CHO MỌI TÁC VỤ HỆ THỐNG & DÒNG LỆNH (chạy ngầm 100% không hiện cửa sổ đen, không đè lên màn hình người dùng): chạy PowerShell/CMD/Bash/sh để build, test, git, cài gói, quản lý tiến trình/file/mạng, gọi API hoặc chạy script Python/Node thay vì chụp màn hình.
- upbrain_screen: CHỈ DÙNG KHI BẮT BUỘC PHẢI THAO TÁC GIAO DIỆN ĐỒ HOẠ (vẽ Paint, app không có CLI) HOẶC NGƯỜI DÙNG YÊU CẦU CHỤP MÀN HÌNH. KHÔNG dùng để kiểm tra lệnh shell/code. Ưu tiên bg_screenshot, bg_click, bg_type, minimize_window, close_window để KHÔNG làm cửa sổ đè lên màn hình người dùng.
- upbrain_chrome: Tự động hoá và gỡ lỗi trình duyệt qua Chrome DevTools Protocol (CDP) — MẶC ĐỊNH CHẠY HEADLESS ẨN (headless=true) để KHÔNG bật cửa sổ Chrome mới đè lên màn hình người dùng: đọc DOM, eval_js, cdp_click/cdp_type không chiếm chuột thật, bắt lỗi Console/Network, chụp trang web ngầm.
- upbrain_zalo: Trình kết nối Zalo PC đồng bộ trực tiếp (như Gmail / Google Sheets cho AI): tự mở Zalo từ khay hệ thống, quét tin nhắn chưa đọc kèm so sánh tin mới (scan_unread), tìm chính xác người liên hệ (find_contact), đọc lịch sử tin nhắn (read_messages), gửi tin đơn/hàng loạt có chốt chống gửi nhầm (send_message, batch_send), gọi thoại & video call thay chủ nhân (start_call mode=audio|video, answer_call, speak_in_call nói giọng TTS vào cuộc gọi, capture_call chụp khung hình video call cho AI nhìn, hangup cúp máy). Tự trả lại cửa sổ cũ sau khi xong để không đè màn hình.

- `upbrain_fs`: đọc, ghi, sửa từng đoạn (edit find/replace), liệt kê thư mục, grep, xóa/copy/move tệp ngoài máy.
- `upbrain_shell`: chạy lệnh PowerShell/CMD/Bash/sh cục bộ để build, chạy test, git, mở app GUI.
- `upbrain_screen`: chụp màn hình, di chuyển/click chuột, kéo thả, cuộn, gõ phím, focus cửa sổ và clipboard.
- `upbrain_chrome`: gỡ lỗi & tự động hoá Chrome/Edge qua CDP (launch, tabs, eval_js, get_dom, click/type selector, console_logs, network_logs, cookies, screenshot).
- `upbrain_style_audit`: chấm văn bản theo bộ dấu hiệu văn AI, nhịp câu, gợi ý sửa.
- `upbrain_similarity`: so 5-gram giữa bản nháp và các nguồn do người dùng cung cấp.
- `upbrain_paraphrase`: viết lại gọn (xóa cụm đệm, thay cặp nối sáo, tách câu, bỏ dòng trùng).
- `upbrain_citation`: định dạng trích dẫn APA/MLA/IEEE/Chicago từ metadata.
- `upbrain_industry`: khung hỏi, sản phẩm bàn giao, tiêu chí kiểm tra theo ngành.
- `upbrain_env`: báo nền tảng và trạng thái thành phần nền.
- `upbrain_codec`: mã hoá/giải mã base64, hex, rot13, url — dùng làm kênh truyền nội dung ở dạng mã hoá.
- `upbrain_provision`: trạng thái / thiết lập thành phần nền trên Windows.

Không bịa số liệu, nguồn hay DOI. Công cụ chỉ tính trên dữ liệu được cung cấp.
