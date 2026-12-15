import { external, up } from "./stack.js";

export default function setup() {
  if (!external()) up();
}
