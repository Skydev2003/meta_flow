import { createRoot } from "react-dom/client";
import { Panel } from "./panel";
import { BrowserStatus } from "./browser-status";

const view = new URLSearchParams(location.search).has("status") ? <BrowserStatus /> : <Panel />;
createRoot(document.getElementById("root")!).render(view);
