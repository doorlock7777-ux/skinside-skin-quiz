import { randomBytes } from "node:crypto";
import { json, makeCookie, clearCookie, readCookie, getUser } from "./_lib.mjs";

export default async (req) => {
  const u = new URL(req.url), p = u.pathname, origin = u.origin;
  const id = process.env.NAVER_CLIENT_ID, secret = process.env.NAVER_CLIENT_SECRET;

  if (p === "/api/me") {
    const s = getUser(req);
    return json(s ? { user: { id: s.id, name: s.name, email: s.email, phone: s.phone } } : { user: null });
  }
  if (p === "/api/logout") {
    return json({ ok: true }, 200, { "set-cookie": clearCookie("sk_s") });
  }
  /* 테스트 전용 로그인: 환경변수 TEST_LOGIN=1 인 시험용 사이트에서만 동작한다. 실제 사이트(skinside.co.kr)에는 절대 설정하지 않는다.
     네이버 앱 검수 없이 결제 흐름을 시험하려는 용도. ?as=이름 으로 서로 다른 시험 회원을 만들 수 있다. */
  if (process.env.TEST_LOGIN === "1" && p === "/api/auth/naver/start") {
    const as = (u.searchParams.get("as") || "tester").replace(/[^A-Za-z0-9]/g, "").slice(0, 20) || "tester";
    const next = /^#\/[\w\-\/%.]*$/.test(u.searchParams.get("next") || "") ? u.searchParams.get("next") : "";
    const h = new Headers({ location: "/" + next });
    h.append("set-cookie", makeCookie("sk_s", { id: "t_" + as, name: "테스트" + as, email: as + "@example.com", phone: "01000000000", exp: Date.now() + 864e5 }, 86400));
    return new Response(null, { status: 302, headers: h });
  }
  if (!id || !secret) return new Response("네이버 로그인이 아직 설정되지 않았어요.", { status: 503 });

  if (p === "/api/auth/naver/start") {
    const next = u.searchParams.get("next") || "";
    const st = randomBytes(12).toString("hex");
    const a = new URL("https://nid.naver.com/oauth2.0/authorize");
    a.search = new URLSearchParams({ response_type: "code", client_id: id, redirect_uri: origin + "/api/auth/naver/callback", state: st }).toString();
    return new Response(null, { status: 302, headers: { location: a.toString(), "set-cookie": makeCookie("sk_st", { st, next, exp: Date.now() + 600000 }, 600) } });
  }

  if (p === "/api/auth/naver/callback") {
    const c = readCookie(req, "sk_st");
    const code = u.searchParams.get("code"), state = u.searchParams.get("state");
    if (!c || !code || c.st !== state) return new Response("로그인 요청이 만료됐어요. 다시 시도해주세요.", { status: 400 });
    const t = await (await fetch("https://nid.naver.com/oauth2.0/token?" + new URLSearchParams({ grant_type: "authorization_code", client_id: id, client_secret: secret, code, state }))).json();
    if (!t.access_token) return new Response("네이버 인증에 실패했어요.", { status: 401 });
    const me = await (await fetch("https://openapi.naver.com/v1/nid/me", { headers: { authorization: "Bearer " + t.access_token } })).json();
    const r = me.response;
    if (!r || !r.id) return new Response("네이버 회원 정보를 가져오지 못했어요.", { status: 401 });
    const sess = { id: "n_" + r.id, name: r.name || r.nickname || "", email: r.email || "", phone: r.mobile || "", exp: Date.now() + 30 * 864e5 };
    const next = /^#\/[\w\-\/%.]*$/.test(c.next || "") ? c.next : "";
    const h = new Headers({ location: "/" + next });
    h.append("set-cookie", makeCookie("sk_s", sess, 30 * 86400));
    h.append("set-cookie", clearCookie("sk_st"));
    return new Response(null, { status: 302, headers: h });
  }
  return json({ error: "not found" }, 404);
};

export const config = { path: ["/api/me", "/api/logout", "/api/auth/naver/start", "/api/auth/naver/callback"] };
