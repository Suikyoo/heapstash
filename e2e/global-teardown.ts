import { down, external } from "./stack.js";

export default function teardown() {
  if (!external() && !process.env.E2E_KEEP_STACK) down();
}
