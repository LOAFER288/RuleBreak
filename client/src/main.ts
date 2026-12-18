import Phaser from "phaser";
import { ARENA_HEIGHT, ARENA_WIDTH, PROJECT_NAME } from "@rulebreak/shared";
import { arena } from "./arena";
import "./lobby";
import "./style.css";

document.querySelector("#project-name")!.textContent = PROJECT_NAME;

new Phaser.Game({
  type: Phaser.CANVAS,
  parent: "game",
  width: ARENA_WIDTH,
  height: ARENA_HEIGHT,
  backgroundColor: "#101b27",
  scale: { mode: Phaser.Scale.FIT, autoCenter: Phaser.Scale.CENTER_BOTH },
  scene: arena,
  banner: false,
});
