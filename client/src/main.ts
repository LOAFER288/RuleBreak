import Phaser from "phaser";
import { PROJECT_NAME } from "@rulebreak/shared";
import "./lobby";
import "./style.css";

document.querySelector("#project-name")!.textContent = PROJECT_NAME;

class TestScene extends Phaser.Scene {
  create() {
    this.add.rectangle(320, 180, 320, 160, 0x254454).setStrokeStyle(2, 0x66e1d3);
    this.add.circle(320, 180, 24, 0x66e1d3);
    document.querySelector("#status")!.textContent = "Phaser 基础场景已加载";
  }
}

new Phaser.Game({
  type: Phaser.CANVAS,
  parent: "game",
  width: 640,
  height: 360,
  backgroundColor: "#101b27",
  scale: { mode: Phaser.Scale.FIT, autoCenter: Phaser.Scale.CENTER_BOTH },
  scene: TestScene,
  banner: false,
});
