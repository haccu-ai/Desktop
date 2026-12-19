export function buildNotice({position = "top", id} = {}) {
  const notice = document.createElement("section");
  notice.className = "mira-notice mira-notice--" + position;
  if (id) notice.id = id;
  notice.setAttribute("role", "status");
  return notice;
}
