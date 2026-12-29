const changes = new EventSource("/__dev/reload");
let connected = false;

changes.addEventListener("reload", () => window.location.reload());
changes.addEventListener("open", () => {
  if (connected) window.location.reload();
  connected = true;
});
