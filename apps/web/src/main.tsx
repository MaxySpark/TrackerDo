import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { AppToastHost } from "./components/AppToastHost.js";
import { WebMcpConfirmHost } from "./components/webmcp/WebMcpConfirmHost.js";
import { WebMcpInspectorModal } from "./components/webmcp/WebMcpInspectorModal.js";
import { initWebMcp } from "./lib/agent.js";
import { FontScaleProvider } from "./lib/font-scale.js";
import { initKeyboardViewport } from "./lib/keyboard-viewport.js";
import { initPwa } from "./lib/pwa.js";
import { ThemeProvider } from "./lib/theme.js";
import { router } from "./router.js";
import "./styles.css";

initWebMcp();
initPwa();
initKeyboardViewport();

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      retry: 1,
    },
  },
});

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <ThemeProvider>
        <FontScaleProvider>
          <QueryClientProvider client={queryClient}>
            <AppToastHost />
            <WebMcpConfirmHost />
            <WebMcpInspectorModal />
            <RouterProvider router={router} />
          </QueryClientProvider>
        </FontScaleProvider>
      </ThemeProvider>
    </StrictMode>,
  );
}
