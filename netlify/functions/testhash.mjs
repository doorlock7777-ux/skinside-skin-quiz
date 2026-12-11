import { scryptSync, randomBytes } from "node:crypto";
/* 시험 사이트 전용: 관리자 비밀번호를 환경변수용 해시로 바꿔준다. 원문은 저장하지 않는다. TEST_LOGIN=1 인 사이트에서만 동작. */
export default async (req) => {
  const h = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
  if (process.env.TEST_LOGIN !== "1") return new Response('{"error":"not found"}', { status: 404, headers: h });
  if (req.method !== "POST") return new Response('{"error":"method"}', { status: 405, headers: h });
  const b = await req.json().catch(() => ({}));
  const v = String(b.pw || "");
  if (v.length < 8) return new Response(JSON.stringify({ error: "8자 이상 입력해주세요" }), { status: 400, headers: h });
  const salt = randomBytes(16).toString("hex");
  return new Response(JSON.stringify({ hash: "scrypt$" + salt + "$" + scryptSync(v, salt, 32).toString("hex") }), { headers: h });
};
export const config = { path: "/api/test/hash" };
