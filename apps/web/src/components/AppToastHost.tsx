import { OverlayHost } from "@ui-sdk/react/overlays";
import { Toast, ToastAction, ToastClose, ToastDescription, ToastTitle } from "@ui-sdk/react/toast";
import { CircleCheck, Info, LoaderCircle, OctagonX, TriangleAlert, X } from "lucide-react";

function ToastStatusIcon({
  type,
}: {
  type: "default" | "success" | "error" | "info" | "warning" | "loading";
}) {
  switch (type) {
    case "success":
      return <CircleCheck className="h-4 w-4" aria-hidden="true" />;
    case "error":
      return <OctagonX className="h-4 w-4" aria-hidden="true" />;
    case "warning":
      return <TriangleAlert className="h-4 w-4" aria-hidden="true" />;
    case "loading":
      return <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />;
    default:
      return <Info className="h-4 w-4" aria-hidden="true" />;
  }
}

export function AppToastHost() {
  return (
    <OverlayHost
      toast={{
        side: "bottom",
        align: "end",
        maxVisible: 4,
        "aria-label": "Notifications",
        children: (item) => (
          <Toast>
            <span className="trackerdo-toast-icon" data-toast-type={item.type}>
              <ToastStatusIcon type={item.type} />
            </span>
            <div className="trackerdo-toast-body">
              <ToastTitle />
              <ToastDescription />
              {(item.action || item.cancel) && (
                <div className="trackerdo-toast-actions">
                  {item.action && <ToastAction />}
                  {item.cancel && (
                    <ToastClose action={item.cancel.onCancel} data-toast-cancel="true">
                      {item.cancel.label}
                    </ToastClose>
                  )}
                </div>
              )}
            </div>
            {item.dismissible !== false && (
              <ToastClose aria-label="Dismiss notification">
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </ToastClose>
            )}
          </Toast>
        ),
      }}
    />
  );
}
