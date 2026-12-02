// The part of React's scheduler (a dependency of react-dom, without typings of its own) the test setup uses.
declare module "scheduler" {
  export const unstable_LowPriority: number;
  export function unstable_scheduleCallback(priority: number, callback: () => void): unknown;
}
