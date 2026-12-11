import { randomBytes } from "node:crypto";
import { getStore } from "@netlify/blobs";
import { orders, BRANDS, mail, esc, tossAuth } from "./_lib.mjs";
import { remaining, payOf, SHIP, amt } from "./_money.mjs";
import { returnPoints } from "./_points.mjs";
import { cashRefunded } from "./_cancel.mjs";

/* CS(문의, 교환, 반품) 티켓. 상태:
   inquiry: open(고객 답변 대기 아님=브랜드 답변 대기) -> answered -> closed
   return/exchange: open -> approved | rejected ; return: approved -> received -> refunded(자동 환불) ; exchange: approved -> closed(교환품 발송) */
export const csStore = () => getStore({ name: "cs", consistency: "strong" });
/* 반품 사유: 단순 변심은 낸 배송비를 돌려주지 않고(무료배송 주문은 반품 후 기준 미만이면 배송비 차감), 불량·오배송은 우리 귀책이라 배송비까지 돌려준다 */
export const REASONS = { change: "단순 변심", fault: "불량·오배송" };
const SHIP_DEFAULT = { fee: 3000, freeOver: 30000 };
/* 이미 반품·환불된 주문 줄(o.items 의 순번). 줄 정보가 없는 예전 환불은 그 브랜드 줄 전부로 본다 */
export const returnedIx = (o) => new Set((o.refunds || []).flatMap((r) => r.lines || (r.brand && r.brand !== SHIP && r.brand !== "_unassigned" ? o.items.map((l, i) => (l.brand === r.brand ? i : -1)).filter((i) => i >= 0) : [])));
export const returnableIx = (o, brand) => { const d = returnedIx(o); return o.items.map((l, i) => (l.brand === brand && !d.has(i) ? i : -1)).filter((i) => i >= 0); };
export const TYPES = { inquiry: "문의", exchange: "교환", return: "반품" };
export const STATUS = { open: "답변 대기", answered: "답변 완료", approved: "승인", rejected: "거절", received: "입고 확인", refunded: "환불 완료", closed: "종료" };
const clip = (s, n) => String(s ?? "").replace(/\s+$/g, "").slice(0, n);

export async function allTickets() {
  const st = csStore();
  const { blobs } = await st.list();
  return (await Promise.all(blobs.map((b) => st.get(b.key, { type: "json" })))).filter(Boolean).sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
}
export const getTicket = (id) => csStore().get(String(id || ""), { type: "json" });
const save = (t) => (t.updatedAt = new Date().toISOString(), csStore().setJSON(t.id, t));
export async function createTicket(user, o, brand, type, text, opt = {}) {
  if (!TYPES[type]) return { error: "종류를 확인해주세요" };
  const msg = clip(text, 1000);
  if (msg.length < 2) return { error: "내용을 입력해주세요" };
  if (!o || o.userId !== user.id || !["paid", "partial", "shipped"].includes(o.status)) return { error: "주문을 찾을 수 없어요" };
  if (!o.items.some((l) => l.brand === brand)) return { error: "주문에 없는 브랜드예요" };
  const shipped = !!(o.shipments && o.shipments[brand] && o.shipments[brand].tracking);
  if (type !== "inquiry" && !shipped) return { error: "발송된 뒤에 교환·반품을 신청할 수 있어요. 발송 전 취소는 문의로 남겨주세요" };
  if (type !== "inquiry") {
    if (remaining(o, brand) <= 0) return { error: "이미 환불이 끝난 상품이에요" };
    const dup = (await allTickets()).find((t) => t.orderId === o.id && t.brand === brand && t.type !== "inquiry" && !["rejected", "refunded", "closed"].includes(t.status));
    if (dup) return { error: "이미 진행 중인 교환·반품이 있어요" };
  }
  let lines, reason;
  if (type === "return") {
    const avail = returnableIx(o, brand);
    lines = Array.isArray(opt.lines) ? [...new Set(opt.lines.map(Number))].filter((i) => avail.includes(i)) : avail;
    if (!lines.length) return { error: "반품할 상품을 선택해주세요" };
    reason = REASONS[opt.reason] ? opt.reason : "change";
  }
  const head = type === "return" ? `[${REASONS[reason]}] 반품 상품: ${lines.map((i) => o.items[i].name + " x" + o.items[i].q).join(", ")}\n` : "";
  const t = { id: "C" + Date.now().toString(36).toUpperCase() + randomBytes(2).toString("hex").toUpperCase(), orderId: o.id, brand, userId: user.id, userName: o.userName || user.name || "", type, ...(type === "return" ? { reason, lines } : {}), status: "open", escalated: false, createdAt: new Date().toISOString(), messages: [{ from: "customer", text: head + msg, at: new Date().toISOString() }] };
  await save(t);
  const b = BRANDS[brand];
  if (b && b.email) await mail(b.email, `[스킨인사이드] ${TYPES[type]} 요청 (${o.id})`, `<p>고객 ${TYPES[type]} 요청이 들어왔어요. 파트너 페이지의 CS 탭에서 확인하고 답변해주세요.</p><p>주문번호 <b>${esc(o.id)}</b></p><blockquote>${esc(msg)}</blockquote>`);
  return { ticket: t };
}
export async function addMessage(t, from, text) {
  const msg = clip(text, 1000);
  if (msg.length < 1) return { error: "내용을 입력해주세요" };
  if (["refunded", "closed"].includes(t.status)) return { error: "종료된 요청이에요" };
  t.messages.push({ from, text: msg, at: new Date().toISOString() });
  if (from === "customer" && t.status === "answered") t.status = "open";
  if (from === "partner" && t.status === "open" && t.type === "inquiry") t.status = "answered";
  await save(t);
  return { ticket: t };
}
export async function escalate(t, from) {
  if (["refunded", "closed"].includes(t.status)) return { error: "종료된 요청이에요" };
  t.escalated = true; t.messages.push({ from: "system", text: (from === "customer" ? "고객" : "브랜드") + "이 운영자 확인을 요청했어요.", at: new Date().toISOString() });
  await save(t); return { ticket: t };
}
export async function decide(t, action, text) {
  if (t.type === "inquiry" || t.status !== "open") return { error: "처리할 수 없는 상태예요" };
  t.status = action === "approve" ? "approved" : "rejected";
  t.messages.push({ from: "partner", text: clip(text, 1000) || (action === "approve" ? "승인했어요." : "거절했어요."), at: new Date().toISOString() });
  await save(t); return { ticket: t };
}
export async function markExchangeSent(t, tracking) {
  if (t.type !== "exchange" || t.status !== "approved") return { error: "처리할 수 없는 상태예요" };
  t.status = "closed"; t.messages.push({ from: "partner", text: "교환품을 발송했어요." + (tracking ? " 송장번호 " + clip(tracking, 30) : ""), at: new Date().toISOString() });
  await save(t); return { ticket: t };
}
export async function close(t, from) {
  if (["refunded", "closed"].includes(t.status)) return { ticket: t };
  t.status = "closed"; t.messages.push({ from, text: "종료했어요.", at: new Date().toISOString() });
  await save(t); return { ticket: t };
}

/* 반품 입고 확인 -> 그 브랜드 상품 금액만 부분 환불(토스). 한 번만 실행 */
export async function receiveAndRefund(t) {
  if (t.type !== "return" || !["approved", "received"].includes(t.status)) return { error: "처리할 수 없는 상태예요" };
  if (t.status === "approved") { t.status = "received"; t.messages.push({ from: "partner", text: "반품 상품 입고를 확인했어요. 환불을 진행해요.", at: new Date().toISOString() }); }
  const st = orders(), o = await st.get(t.orderId, { type: "json" });
  if (!o) return { error: "주문 없음" };
  o.refunds = o.refunds || [];
  if (o.refunds.some((r) => r.ticketId === t.id)) { t.status = "refunded"; await save(t); return { ticket: t }; }
  /* 반품한 상품 줄 기준으로 환불한다(같은 브랜드의 다른 상품은 그대로). 줄 정보가 없는 예전 요청은 그 브랜드 남은 줄 전부 */
  const avail = returnableIx(o, t.brand), lines = (t.lines || avail).filter((i) => avail.includes(i));
  const amount = Math.min(amt(lines.map((i) => o.items[i])), remaining(o, t.brand));
  if (!(amount > 0)) { t.refundError = "환불 금액을 확인해주세요"; await save(t); return { ticket: t, error: t.refundError }; }
  const fault = t.reason === "fault", rule = o.shipRule || SHIP_DEFAULT;
  const after = new Set([...returnedIx(o), ...lines]), subAfter = amt(o.items.filter((_, i) => !after.has(i)));
  /* 우리 귀책: 상품을 전부 돌려받는 반품이면 낸 배송비도 환불. 단순 변심: 무료배송이었는데 반품 후 기준 미만이면 배송비를 차감 */
  const shipBack = fault && subAfter === 0 ? Math.max(0, remaining(o, SHIP)) : 0;
  const shipKeep = !fault && !(o.shipFee > 0) && rule.freeOver > 0 && subAfter < rule.freeOver ? Math.min(rule.fee || 0, amount) : 0;
  /* 포인트를 쓴 주문은 환불도 같은 비율로 나눠서: 포인트로 낸 몫은 포인트로, 나머지는 카드·계좌로 돌려준다 */
  const gross = amount + shipBack, P = o.pointsUsed || 0, pointsPart = P ? Math.max(0, Math.min(P - (o.pointsReturned || 0), Math.round((gross * P) / (o.total || 1)))) : 0;
  const cash = Math.max(0, Math.min(gross - shipKeep - pointsPart, payOf(o) - cashRefunded(o)));
  let tx;
  if (cash > 0) {
    if (!o.paymentKey) { t.refundError = "결제 정보가 없어요"; await save(t); return { ticket: t, error: t.refundError }; }
    let r, j;
    try {
      r = await fetch(`https://api.tosspayments.com/v1/payments/${encodeURIComponent(o.paymentKey)}/cancel`, {
        method: "POST", headers: { authorization: tossAuth(), "content-type": "application/json", "Idempotency-Key": t.id },
        body: JSON.stringify({ cancelReason: "반품 환불 " + t.id, cancelAmount: cash }),
      });
      j = await r.json().catch(() => ({}));
    } catch (e) { r = { ok: false }; j = { message: "결제사 연결 실패" }; }
    if (!r.ok) { t.refundError = j.message || "환불 실패"; await save(t); return { ticket: t, error: t.refundError }; }
    tx = ((j.cancels || []).slice(-1)[0] || {}).transactionKey;
  }
  const at = new Date().toISOString();
  o.refunds.push({ ticketId: t.id, brand: t.brand, amount, cash: cash - shipBack > 0 ? cash - shipBack : 0, lines, ...(shipKeep ? { shipKeep } : {}), ...(pointsPart ? { points: pointsPart } : {}), at, ...(tx ? { tx } : {}) });
  if (shipBack > 0) o.refunds.push({ ticketId: t.id, brand: SHIP, amount: shipBack, cash: Math.min(shipBack, cash), at });
  if (pointsPart) await returnPoints(o, pointsPart, "반품 환불", "ret-" + t.id).catch(() => {});
  try { const ids = new Set(lines.map((i) => o.items[i].id)); const { voidRefs } = await import("./_community.mjs"); await voidRefs(o, t.brand, ids); } catch {}
  await st.setJSON(o.id, o);
  delete t.refundError; t.status = "refunded"; t.refundAmount = gross - shipKeep;
  t.messages.push({ from: "system", text: (gross - shipKeep).toLocaleString("ko-KR") + "원이 환불됐어요." + (shipBack ? " (배송비 " + shipBack.toLocaleString("ko-KR") + "원 포함)" : "") + (shipKeep ? " (무료배송 혜택 회수 배송비 " + shipKeep.toLocaleString("ko-KR") + "원 차감)" : ""), at: new Date().toISOString() });
  await save(t);
  const mine = (BRANDS[t.brand] || {}).name || t.brand;
  if (o.userEmail) await mail(o.userEmail, "[스킨인사이드] 환불이 완료됐어요", `<p>${esc(mine)} 반품 건(${esc(o.id)})의 환불 ${(gross - shipKeep).toLocaleString("ko-KR")}원이 진행됐어요. 카드사나 결제 수단에 따라 반영까지 며칠 걸릴 수 있어요.</p>`);
  return { ticket: t };
}

/* 고객에게는 이름/주소 같은 내부 정보를 빼고 보여준다 */
export const forCustomer = (t) => ({ id: t.id, orderId: t.orderId, brand: t.brand, brandName: (BRANDS[t.brand] || {}).name || t.brand, type: t.type, status: t.status, escalated: t.escalated, createdAt: t.createdAt, updatedAt: t.updatedAt, refundAmount: t.refundAmount || 0, messages: t.messages });
