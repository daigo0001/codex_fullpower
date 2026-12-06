// Preserve links to YOSORA tabs from before the portal existed.
const astronomyTabs = new Set(["#sky", "#favorites", "#journal"]);

function openLegacyTab() {
  if (!astronomyTabs.has(location.hash)) return;
  const destination = new URL("./yosora/", location.href);
  destination.hash = location.hash;
  location.replace(destination);
}

window.addEventListener("hashchange", openLegacyTab);
openLegacyTab();

for (const group of document.querySelectorAll(".app-group")) {
  const tray = group.querySelector(".group-icon-tray");
  for (const icon of group.querySelectorAll(":scope > .app-grid .app-icon > svg")) {
    const vial = document.createElement("span");
    vial.className = "group-icon-vial";
    vial.append(icon.cloneNode(true));
    tray.append(vial);
  }
}
