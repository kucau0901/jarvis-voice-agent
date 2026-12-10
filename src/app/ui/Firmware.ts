import { api, authHeaders } from "../key";
import { sizeSaid } from "../jobWords";
import { ago, arm, button, el } from "./util";

interface FirmwareView {
  id: string;
  version: string;
  size: number;
  at: number;
  latest: boolean;
}

/**
 * Settings → Wall panel firmware (src/worker/lib/firmware.ts): a build for
 * the household's wall panels uploaded here, and which of those kept is the
 * one they are to have. `changed`: told when its mark in the menu may have.
 */
export function firmwareSection(key: string, changed: () => void): HTMLElement {
  const box = el("section", "svc firmware");
  box.dataset.section = "firmware";
  box.dataset.title = "Wall panel firmware";
  box.dataset.state = "off";
  const list = el("div", "rlist");
  const res = el("div", "res");
  const say = (text: string, bad = false) => {
    res.textContent = text;
    res.classList.toggle("bad", bad);
  };

  const load = async (): Promise<void> => {
    const { firmware } = (await api(key, "GET", "/api/firmware")) as { firmware: FirmwareView[] };
    box.dataset.state = firmware.some((f) => f.latest) ? "on" : "off";
    changed();
    list.replaceChildren(...(firmware.length ? firmware.map(row) : [el("p", "note", "None yet.")]));
  };

  /** One change: made, the list read again, and said; or why not. */
  const act = async (go: () => Promise<unknown>, said: string): Promise<void> => {
    try {
      await go();
      await load();
      say(said);
    } catch (e) {
      say(e instanceof Error ? e.message : String(e), true);
    }
  };

  const row = (f: FirmwareView): HTMLElement => {
    const one = el("div", "routine");
    const top = el("div", "rtop");
    top.append(el("b", "", f.version), el("small", "", f.latest ? "Latest" : ""));
    const btns = el("div", "rowbtns");
    if (!f.latest) btns.append(button("Make it the latest", () => void act(() => api(key, "PATCH", "/api/firmware", { id: f.id }), `${f.version} is the latest now.`)));
    const remove = button("Remove", () => {});
    arm(remove, "Remove it?", () => act(() => api(key, "DELETE", `/api/firmware?id=${f.id}`), "Removed."));
    btns.append(remove);
    one.append(top, el("div", "rfacts", `${sizeSaid(f.size)} · uploaded ${ago(f.at)}`), btns);
    return one;
  };

  const pick = el("input");
  pick.type = "file";
  pick.hidden = true;
  const upload = button("Upload firmware…", () => pick.click(), "primary");
  pick.addEventListener("change", async () => {
    const file = pick.files?.[0];
    if (!file) return;
    upload.disabled = true;
    say(`Sending ${sizeSaid(file.size)}…`);
    await act(async () => {
      const r = await fetch("/api/firmware", { method: "POST", headers: { ...authHeaders(key), "Content-Type": "application/octet-stream" }, body: file });
      const data = (await r.json().catch(() => ({}))) as { error?: string };
      if (!r.ok) throw new Error(data.error ?? `server said ${r.status}`);
    }, "Uploaded: it is the latest now.");
    pick.value = "";
    upload.disabled = false;
  });

  const btns = el("div", "rowbtns");
  btns.append(upload, pick);
  box.append(
    el("h3", "", "Wall panel firmware"),
    el("p", "note",
      "What runs on the household's wall panels. Upload jarvis_panel.bin, from the panel's build folder, and it is the latest at once. " +
      "Panels install the latest by themselves at the time chosen on the panel (at night unless changed), or now from the panel's " +
      "Settings, with \"Check for updates\". The newest three are kept, to go back to."),
    btns, res, list);
  void load().catch((e: unknown) => say(`Could not read the firmware: ${e instanceof Error ? e.message : String(e)}`, true));
  return box;
}
