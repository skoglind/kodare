// Asking for the setup guide from elsewhere (TASK-000087): Settings › Global's "Run the guide…" sets it, the app shell
// shows the guide and clears it when the guide closes. Framework-free.
import { createStore } from "zustand/vanilla";

export const guideRequest = createStore<{ open: boolean }>(() => ({ open: false }));

export const requestGuide = () => guideRequest.setState({ open: true });
export const clearGuideRequest = () => guideRequest.setState({ open: false });
