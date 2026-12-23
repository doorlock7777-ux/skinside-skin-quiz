/* 홈 화면 앱(PWA)용 서비스워커. 화면·주문·결제는 항상 서버에서 새로 받고 아무것도 저장하지 않는다 */
self.addEventListener("install", function(){ self.skipWaiting(); });
self.addEventListener("activate", function(e){ e.waitUntil(self.clients.claim()); });
self.addEventListener("fetch", function(){});
