(() => {
  const lab = globalThis.ContainerLab ??= {};

  window.addEventListener("DOMContentLoaded", () => {
    const $ = (id) => document.getElementById(id);
    const links = [...document.querySelectorAll("[data-tab]")];
    const sections = new Map(links.map(({ dataset }) => [dataset.tab, $(dataset.tab)]));
    const views = new Map([
      ["docker", () => lab.mountDocker($("docker-workspace"))],
      ["compose", () => lab.mountCompose($("compose-workspace"))],
      ["kubernetes", () => lab.mountKubernetes($("kube-workspace"))],
    ]);
    const mounted = new Set();
    const fileSelect = $("sample-file");
    const preview = $("sample-preview");
    const status = $("sample-status");
    const files = new Map(lab.sampleFiles.map(({ path, content }) => [path, content]));

    for (const path of files.keys()) fileSelect.add(new Option(path, path));

    function displayFile() {
      preview.textContent = files.get(fileSelect.value);
      preview.scrollTop = 0;
      status.textContent = "";
    }

    fileSelect.addEventListener("change", displayFile);
    $("copy-sample").addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(preview.textContent);
        status.textContent = "ファイル内容をコピーしました。";
      } catch {
        const selection = document.getSelection();
        const range = document.createRange();
        range.selectNodeContents(preview);
        preview.focus();
        selection.removeAllRanges();
        selection.addRange(range);
        status.textContent = "選択した内容をコピーしてください。";
      }
    });
    $("sample-browser").hidden = false;
    displayFile();

    function show(move = false) {
      const hash = location.hash.slice(1);
      const id = sections.has(hash) ? hash : "docker";
      for (const [key, panel] of sections) panel.hidden = key !== id;
      for (const link of links) {
        if (link.dataset.tab === id) link.setAttribute("aria-current", "page");
        else link.removeAttribute("aria-current");
      }
      if (views.has(id) && !mounted.has(id)) {
        views.get(id)();
        mounted.add(id);
      }
      if (move) {
        const panel = sections.get(id);
        panel.tabIndex = -1;
        panel.focus({ preventScroll: true });
        $("workbench").scrollIntoView({ block: "start" });
      }
    }

    window.addEventListener("hashchange", () => show(true));
    document.addEventListener("click", event => {
      const link = event.target.closest('a[href^="#"]');
      if (link?.hash === location.hash && sections.has(link.hash.slice(1)) &&
          event.button === 0 && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
        event.preventDefault();
        show(true);
      }
    });
    show();
  });
})();
