/**
 * test_fixes.js - Kiểm thử hồi quy cho các lỗi đã sửa:
 *  - Import dữ liệu PayOS "bẩn" (số, null, boolean dạng chuỗi, CSV dấu ;)
 *  - Check-in thủ công tuân theo đúng quy tắc quét QR
 *  - Thống kê Dashboard không tính vé hủy vào "Chưa soát"
 *  - Bộ test không đụng vào data/tickets.db thật
 */

const { TEST_DB_PATH } = require('./setup-test-db'); // PHẢI đứng đầu
const path = require('path');
const http = require('http');
const ROOT_DIR = path.resolve(__dirname, '..');
const { app, db } = require(path.join(ROOT_DIR, 'server'));
const { importTicketsData } = require(path.join(ROOT_DIR, 'import'));

let passed = 0;
function assert(cond, msg) {
  if (!cond) {
    console.error(`  ❌ THẤT BẠI: ${msg}`);
    throw new Error(msg);
  }
  passed++;
  console.log(`  ✔ ĐẠT: ${msg}`);
}

function request(port, method, urlPath, body, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const headers = { ...extraHeaders };
    if (data) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(data);
    }
    const req = http.request({
      host: '127.0.0.1', port, method, path: urlPath, headers
    }, (res) => {
      let raw = '';
      res.on('data', c => { raw += c; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(raw); } catch (e) { json = raw; }
        resolve({ status: res.statusCode, body: json });
      });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

const get = (code) => db.prepare('SELECT * FROM tickets WHERE code = ?').get(code);

async function run() {
  console.log('\n=====================================================================');
  console.log('🚀 KIỂM THỬ HỒI QUY CÁC LỖI ĐÃ SỬA');
  console.log('=====================================================================\n');

  console.log('[F0] Bộ test chạy trên DB tạm...');
  assert(!path.resolve(TEST_DB_PATH).startsWith(path.join(ROOT_DIR, 'data')), `DB test nằm ngoài thư mục data/ (${TEST_DB_PATH})`);
  db.exec('DELETE FROM scan_log; DELETE FROM tickets;');

  // ---------------------------------------------------------------
  console.log('\n[F1] Import JSON PayOS có kiểu dữ liệu lạ...');
  const dirtyJson = JSON.stringify({
    tickets: [
      { ticketCode: 'hvc-num-001 ', customerName: 'Khách Số', phone: 912345678, status: 'valid', checkedIn: 'false', orderId: 123456, payosOrderCode: 123456 },
      { ticketCode: 'HVC-NUM-002', customerName: 'Khách Hủy', status: 'Đã hủy', checkedIn: 0 },
      { ticketCode: 'HVC-NUM-003', customerName: 'Khách Vào Sẵn', status: null, checkedIn: 'true', checkedInAt: '2026-11-20T18:00:00+07:00' },
      { ticketCode: 'HVC-NUM-004', customerName: null, status: 'VALID', note: 42 },
      null,
      'rác',
      { ticketCode: null, customerName: 'Không có mã' },
      { ticketCode: { nested: true }, customerName: 'Mã sai kiểu' }
    ]
  });
  const r1 = importTicketsData(dirtyJson, 'payos.json');
  assert(r1.countTotal === 4, 'Import 4 vé hợp lệ, bỏ qua phần tử null/chuỗi/thiếu mã (không crash)');
  assert(get('HVC-NUM-001') && get('HVC-NUM-001').checked_in === 0, 'checkedIn: "false" (chuỗi) được hiểu là CHƯA soát');
  assert(get('HVC-NUM-001').status === 'VALID', 'status "valid" viết thường được chuẩn hóa thành VALID');
  assert(get('HVC-NUM-001').phone === '0912345678', 'Số điện thoại dạng số bị mất số 0 được khôi phục');
  assert(get('HVC-NUM-001').order_id === '123456', 'orderId dạng số được lưu thành chuỗi');
  assert(get('HVC-NUM-002').status === 'CANCELLED', 'status "Đã hủy" được chuẩn hóa thành CANCELLED');
  assert(get('HVC-NUM-003').checked_in === 1 && get('HVC-NUM-003').status === 'VALID', 'checkedIn: "true" + status null -> đã soát, VALID');
  assert(get('HVC-NUM-004').note === '42' && get('HVC-NUM-004').name === '', 'note dạng số và tên null không gây lỗi');

  let threw = false;
  try { importTicketsData(JSON.stringify([null, 1, 'x']), 'bad.json'); } catch (e) { threw = /Không tìm thấy vé/.test(e.message); }
  assert(threw, 'File JSON không có vé nào hợp lệ báo lỗi rõ ràng thay vì crash');

  // ---------------------------------------------------------------
  console.log('\n[F2] Import CSV từ Excel tiếng Việt (dấu chấm phẩy ;)...');
  const semicolonCsv = '﻿Mã vé;Họ tên;Số điện thoại;Trạng thái;Đã check-in;Ghi chú\r\n' +
    'HVC-SEMI-001;Nguyễn Văn Chấm;987654321;Hợp lệ;Chưa vào;voucher nước\r\n' +
    'HVC-SEMI-002;Trần Phẩy;0901111222;CANCELLED;;\r\n';
  const r2 = importTicketsData(semicolonCsv, 'excel.csv');
  assert(r2.countTotal === 2, 'CSV dùng dấu ; đọc đúng 2 vé');
  const semi1 = get('HVC-SEMI-001');
  assert(semi1 && semi1.name === 'Nguyễn Văn Chấm' && semi1.note === 'voucher nước', 'Tách cột đúng với dấu ;');
  assert(semi1.status === 'VALID' && semi1.checked_in === 0, '"Hợp lệ" -> VALID, "Chưa vào" -> chưa soát');
  assert(semi1.phone === '0987654321', 'SĐT bị Excel cắt số 0 được khôi phục');

  // ---------------------------------------------------------------
  const server = http.createServer(app);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;

  try {
    console.log('\n[F3] Check-in thủ công tuân theo quy tắc quét QR...');
    const cancelled = await request(port, 'POST', '/api/manual-checkin', { code: 'HVC-NUM-002' });
    assert(cancelled.body.status === 'NOT_VALID_STATUS', 'Check-in tay vé CANCELLED bị từ chối');
    assert(get('HVC-NUM-002').checked_in === 0, 'Vé CANCELLED vẫn chưa được đánh dấu đã soát');

    const first = await request(port, 'POST', '/api/manual-checkin', { code: 'hvc-num-001', gate: 'Cổng A' });
    assert(first.status === 200 && first.body.status === 'OK' && first.body.checked_in === 1, 'Check-in tay vé hợp lệ thành công');
    const firstAt = get('HVC-NUM-001').checked_at;

    const again = await request(port, 'POST', '/api/manual-checkin', { code: 'HVC-NUM-001', gate: 'Cổng B', toggle: false });
    assert(again.body.status === 'DUPLICATE', 'Check-in tay lần 2 báo DUPLICATE');
    assert(again.body.gate === 'Cổng A', 'DUPLICATE chỉ rõ cổng đã soát trước đó');
    const after = get('HVC-NUM-001');
    assert(after.checked_at === firstAt && after.gate === 'Cổng A', 'Lượt soát cũ KHÔNG bị ghi đè giờ/cổng');

    const logs = db.prepare('SELECT result FROM scan_log WHERE code = ? ORDER BY id').all('HVC-NUM-001').map(r => r.result);
    assert(JSON.stringify(logs) === JSON.stringify(['OK', 'DUPLICATE']), `Nhật ký ghi đúng OK rồi DUPLICATE (${logs.join(', ')})`);

    const scanAfterManual = await request(port, 'POST', '/api/scan', { code: 'HVC-NUM-001', gate: 'Cổng C' });
    assert(scanAfterManual.body.status === 'DUPLICATE', 'Quét QR sau khi check-in tay báo DUPLICATE');

    const undo = await request(port, 'POST', '/api/manual-checkin', { code: 'HVC-NUM-001', toggle: true });
    assert(undo.body.status === 'OK' && get('HVC-NUM-001').checked_in === 0, 'Hoàn tác thủ công vẫn hoạt động như cũ');

    const unknown = await request(port, 'POST', '/api/manual-checkin', { code: 'HVC-KHONG-CO' });
    assert(unknown.status === 404, 'Mã không tồn tại trả về 404');

    console.log('\n[F4] Request có kiểu dữ liệu lạ không làm sập server...');
    const numCode = await request(port, 'POST', '/api/scan', { code: 12345 });
    assert(numCode.status === 200 && numCode.body.status === 'INVALID', 'Quét với code dạng số trả INVALID thay vì lỗi 500');
    const objCode = await request(port, 'POST', '/api/manual-checkin', { code: { a: 1 } });
    assert(objCode.status === 400, 'Check-in tay với code dạng object trả 400');
    const unauthNote = await request(port, 'POST', '/api/tickets/HVC-NUM-004/note', { note: 'Hack' });
    assert(unauthNote.status === 403 && get('HVC-NUM-004').note !== 'Hack',
      'Sửa ghi chú khi không có PIN Admin bị từ chối (403 Forbidden)');
    const numNote = await request(port, 'POST', '/api/tickets/HVC-NUM-004/note', { note: 99 }, { 'x-admin-pin': '123456' });
    assert(numNote.status === 200 && get('HVC-NUM-004').note === '99', 'Sửa ghi chú từ Admin với giá trị số không lỗi');
    const badImport = await request(port, 'POST', '/api/import', { content: 123 });
    assert(badImport.status === 400, 'Import với content không phải chuỗi trả 400');
    const arrSearch = await request(port, 'GET', '/api/tickets?search=a&search=b&status=all');
    assert(arrSearch.status === 200, 'Tham số search lặp lại không gây lỗi 500');

    console.log('\n[F5] Thống kê Dashboard...');
    // Dữ liệu hiện tại: NUM-001 (VALID, chưa), NUM-002 (CANCELLED), NUM-003 (VALID, đã), NUM-004 (VALID, chưa),
    //                   SEMI-001 (VALID, chưa), SEMI-002 (CANCELLED)
    const stats = (await request(port, 'GET', '/api/stats')).body;
    assert(stats.all === 6, 'Tất cả = 6 vé');
    assert(stats.checked === 1, 'Đã soát = 1 vé');
    assert(stats.unchecked === 3, 'Chưa soát = 3 vé (KHÔNG tính 2 vé đã hủy)');
    assert(stats.cancelled === 2, 'Trả về số vé đã hủy = 2');
    assert(stats.all === stats.checked + stats.unchecked + stats.cancelled, 'Tất cả = Đã soát + Chưa soát + Đã hủy');

    const uncheckedList = (await request(port, 'GET', '/api/tickets?status=unchecked')).body;
    assert(uncheckedList.total === stats.unchecked, 'Bộ lọc "Chưa soát" khớp với số trên thẻ Dashboard');
    assert(uncheckedList.tickets.every(t => t.status === 'VALID'), 'Bộ lọc "Chưa soát" không chứa vé đã hủy');

    console.log('\n[F6] Import cấu trúc JSON Order mới (realTicketCodes, maskedTickets, rawTime, APPROVED) & Xóa vé...');
    const orderJson = JSON.stringify([
      {
        id: 'ORD-488591144',
        name: 'Đàm Vĩnh Hưng',
        phone: '0973747839',
        email: '030241250106@st.buh.edu.vn',
        facebook: 'https://www.facebook.com/messages/e2ee/t/1091619970510737',
        referrer: 'Nguyễn Quang Minh',
        quantity: 1,
        voucherCode: '',
        discountAmount: 0,
        totalAmount: 339000,
        transferMemo: '',
        payosOrderCode: '488591144',
        paymentMethod: 'payos_qr',
        imageUrl: '',
        status: 'APPROVED',
        verifiedBy: 'PayOS Server Verified',
        maskedTickets: ['HVC-SD****-****'],
        ticketCodes: [],
        realTicketCodes: ['HVC-SDHJ9S-4612'],
        emailSent: true,
        createdAtText: '18:29 28/11/2026',
        rawTime: 1795865376155,
        dateKey: '2026-11-28',
        hourOfDay: 18
      },
      {
        id: 'ORD-MULTI-999',
        name: 'Nguyễn Văn A',
        phone: '0911222333',
        email: 'a@example.com',
        quantity: 2,
        voucherCode: 'VIP20',
        totalAmount: 600000,
        paymentMethod: 'payos_qr',
        status: 'PAID',
        maskedTickets: ['HVC-AA****-****', 'HVC-BB****-****'],
        ticketCodes: [],
        realTicketCodes: ['HVC-MULTI-001', 'HVC-MULTI-002'],
        createdAtText: '09:15 29/11/2026'
      },
      {
        id: 'ORD-PENDING-EMPTY',
        name: 'Chưa Thanh Toán',
        quantity: 1,
        status: 'PENDING',
        maskedTickets: ['HVC-PN****-****'],
        ticketCodes: [],
        realTicketCodes: []
      },
      {
        id: 'ORD-FALLBACK-CODE',
        name: 'Khách Fallback',
        quantity: 1,
        status: 'APPROVED',
        maskedTickets: ['HVC-FB****-****'],
        ticketCodes: ['HVC-FALLBACK-01'],
        dateKey: '2026-11-30',
        hourOfDay: 14
      }
    ]);

    const r6 = await request(port, 'POST', '/api/import', { filename: 'orders.json', content: orderJson });
    assert(r6.status === 200 && r6.body.countTotal === 4, `Import JSON Order tạo đúng 4 vé thật (thực tế: ${r6.body.countTotal})`);

    const hvh = get('HVC-SDHJ9S-4612');
    assert(hvh && hvh.status === 'VALID' && hvh.order_id === 'ORD-488591144' && hvh.name === 'Đàm Vĩnh Hưng',
      'Đơn APPROVED tự map sang status VALID, order_id ORD-488591144');
    assert(hvh.issued_at === '2026-11-28T18:29:36+07:00',
      `rawTime 1795865376155 quy đổi chính xác sang giờ VN ISO (${hvh.issued_at})`);
    assert(!get('HVC-SD****-****') && !get('HVC-PN****-****'),
      'Không import mã che dấu maskedTickets chứa dấu * và bỏ qua đơn PENDING rỗng');

    const m1 = get('HVC-MULTI-001');
    const m2 = get('HVC-MULTI-002');
    assert(m1 && m1.label === 'Vé 1/2' && m2 && m2.label === 'Vé 2/2',
      'Đơn có 2 realTicketCodes tự tách thành Vé 1/2 và Vé 2/2');
    assert(m1.issued_at === '2026-11-29T09:15:00+07:00' && m1.note === 'Voucher: VIP20',
      `Đọc createdAtText không cần rawTime & tự gắn Voucher note (${m1.issued_at} | ${m1.note})`);
    assert(get('HVC-FALLBACK-01') && get('HVC-FALLBACK-01').issued_at === '2026-11-30T14:00:00+07:00',
      'Đọc ticketCodes làm fallback khi không có realTicketCodes và map dateKey+hourOfDay');

    const detailHvh = await request(port, 'GET', '/api/tickets/HVC-SDHJ9S-4612');
    assert(detailHvh.status === 200 && detailHvh.body.paymentInfo.includes('payos_qr') && detailHvh.body.paymentInfo.includes('Nguyễn Quang Minh'),
      `Chi tiết vé trả paymentInfo đầy đủ (${detailHvh.body.paymentInfo})`);

    const scanOrderTicket = await request(port, 'POST', '/api/scan', { code: 'HVC-SDHJ9S-4612', gate: 'Cổng chính' });
    assert(scanOrderTicket.status === 200 && scanOrderTicket.body.status === 'OK',
      'Quét QR vé nhập từ JSON Order hoạt động chính xác (OK)');

    // Kiểm tra bảo vệ Admin PIN trước khi xóa từng vé
    const delUnauth = await request(port, 'DELETE', '/api/tickets/HVC-SDHJ9S-4612');
    assert(delUnauth.status === 403 && Boolean(get('HVC-SDHJ9S-4612')),
      'DELETE /api/tickets/:code không có PIN Admin bị từ chối (403) và không xóa vé');
    const delWrongPin = await request(port, 'DELETE', '/api/tickets/HVC-SDHJ9S-4612', undefined, { 'x-admin-pin': '000000' });
    assert(delWrongPin.status === 403 && Boolean(get('HVC-SDHJ9S-4612')),
      'DELETE /api/tickets/:code sai PIN Admin bị từ chối (403)');

    // Kiểm tra xóa từng vé bằng PIN Admin
    const delOne = await request(port, 'DELETE', '/api/tickets/HVC-SDHJ9S-4612', undefined, { 'x-admin-pin': '123456' });
    assert(delOne.status === 200 && delOne.body.success === true && !get('HVC-SDHJ9S-4612'),
      'DELETE /api/tickets/:code với PIN Admin xóa thành công đúng 1 vé khỏi CSDL');
    const delMissing = await request(port, 'DELETE', '/api/tickets/HVC-SDHJ9S-4612', undefined, { 'x-admin-pin': '123456' });
    assert(delMissing.status === 404, 'Xóa vé không tồn tại trả về 404');

    // Kiểm tra bảo vệ Admin PIN trước khi xóa toàn bộ vé
    const clearUnauth = await request(port, 'DELETE', '/api/tickets');
    assert(clearUnauth.status === 403 && Boolean(get('HVC-MULTI-001')),
      'DELETE /api/tickets không có PIN Admin bị từ chối (403) và giữ nguyên dữ liệu');

    // Kiểm tra xóa toàn bộ vé bằng PIN Admin
    const delAll = await request(port, 'DELETE', '/api/tickets', undefined, { 'x-admin-pin': '123456' });
    assert(delAll.status === 200 && delAll.body.success === true && delAll.body.deletedTickets >= 8,
      `DELETE /api/tickets với PIN Admin xóa toàn bộ dữ liệu vé (${delAll.body.deletedTickets} vé)`);
    const statsAfterClear = (await request(port, 'GET', '/api/stats')).body;
    assert(statsAfterClear.all === 0 && statsAfterClear.checked === 0 && statsAfterClear.unchecked === 0,
      'Thống kê Dashboard về 0/0/0 sau khi xóa toàn bộ vé');
  } finally {
    server.close();
  }

  console.log('\n=====================================================================');
  console.log(`🎉 ĐÃ ĐẠT ${passed} KIỂM TRA HỒI QUY`);
  console.log('=====================================================================\n');
  process.exit(0);
}

run().catch(err => {
  console.error('\n❌ LỖI KIỂM THỬ:', err);
  process.exit(1);
});
