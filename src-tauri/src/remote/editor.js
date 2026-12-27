const byId = id => document.getElementById(id);
const status = byId("status");
let key = sessionStorage.getItem("session");
async function request(path, options = {}) {
  const response = await fetch("/" + path, { ...options, headers: { "x-hatecut": key } });
  if (!response.ok) throw Error(response.status === 401 ? "请在桌面重新配对" : "请求失败，请刷新");
  return response;
}
async function connect() {
  if (location.hash) {
    key = location.hash.slice(1);
    history.replaceState(null, "", "/");
    key = await (await request("pair", { method: "POST" })).text();
    sessionStorage.setItem("session", key);
  }
  const doc = await (await request("document")).json();
  byId("words").textContent = doc.words.map(word => word.text).join("");
  status.textContent = "已连接 · 版本 " + doc.revision;
}
connect().catch(error => status.textContent = error.message);
