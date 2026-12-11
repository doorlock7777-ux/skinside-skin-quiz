"""결제 시험용 별도 사이트 빌드 만들기 (실제 사이트에는 올리지 않는다).
사용: python3 scripts/make_test_build.py <출력폴더> [토스 클라이언트 키(test_ck_...)]
현재 커밋(dev)을 깨끗하게 복사한 뒤 아래만 바꾼다.
  - config.js: MODE checkout, LOGIN true, STORE_OPEN true, TOSS_CLIENT_KEY
  - 시험 상품 2개(1,000원 / 20,000원)와 시험 브랜드(수수료 33%) 추가
  - 모든 페이지 검색 노출 금지(noindex)
시험 사이트의 Netlify 환경변수: TEST_LOGIN=1, TOSS_SECRET_KEY(test_sk_...), SESSION_SECRET, (관리자 쓰려면 ADMIN_ID/ADMIN_PW_HASH/ADMIN_PW2_HASH)"""
import json, os, re, subprocess, sys, tarfile, io
R = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
out = sys.argv[1]; key = sys.argv[2] if len(sys.argv) > 2 else ""
os.makedirs(out, exist_ok=True)
tar = subprocess.run(["git", "-C", R, "archive", "HEAD"], check=True, stdout=subprocess.PIPE).stdout
tarfile.open(fileobj=io.BytesIO(tar)).extractall(out)
def sub(path, f):
    p = os.path.join(out, path); s = open(p, encoding="utf-8").read(); n = f(s); assert n != s, path; open(p, "w", encoding="utf-8").write(n)
sub("public/config.js", lambda s: re.sub(r'MODE: "link"', 'MODE: "checkout"', re.sub(r'LOGIN: false', 'LOGIN: true', re.sub(r'TOSS_CLIENT_KEY: ""', 'TOSS_CLIENT_KEY: %s' % json.dumps(key), s))))
def prods(s):
    d = json.loads(s)
    for pid, price, name in (("test-1000", 1000, "테스트 상품 1,000원"), ("test-20000", 20000, "테스트 상품 20,000원")):
        d["products"].insert(0, {"id": pid, "brand": "testbrand", "brandName": "테스트브랜드", "name": name, "price": price, "list": price * 2, "cat": "cl", "img": "images/p/bonkorea-cl.webp", "url": "", "note": "결제 시험용 상품입니다", "soldOut": False, "hot": True})
    return json.dumps(d, ensure_ascii=False, indent=1)
sub("public/data/products.json", prods)
sub("netlify/functions/_brands.mjs", lambda s: s.replace('export default {\n', 'export default {\n "testbrand": { "name": "테스트브랜드", "email": "", "fee": 33 },\n', 1))
sub("netlify.toml", lambda s: s + '\n[[headers]]\n  for = "/*"\n  [headers.values]\n    X-Robots-Tag = "noindex, nofollow"\n')
print("ok", out)
