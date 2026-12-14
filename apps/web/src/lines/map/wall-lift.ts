import { type Layer, LayerExtension } from "@deck.gl/core";

export interface WallLiftProps<T> {
  /** Height of the line above its path, as a share of a full wall. */
  readonly getWallShare: (item: T) => number;
  readonly wallM: number;
}

const wallLift = {
  name: "wallLift",
  vs: `\
layout(std140) uniform wallLiftUniforms {
  float wallM;
} wallLift;
`,
  uniformTypes: { wallM: "f32" },
} as const;

/**
 * Raises a path above the relief its vertices stand on by its share of a full wall. The full wall is a uniform, so a
 * zooming camera moves the line without touching its vertices; a model matrix would scale the relief with the wall.
 */
export class WallLiftExtension extends LayerExtension {
  static override extensionName = "WallLiftExtension";
  static override defaultProps = {
    getWallShare: { type: "accessor", value: 0 },
    wallM: 0,
  };

  override getShaders(): unknown {
    return {
      modules: [wallLift],
      inject: {
        "vs:#decl": "in float instanceWallShares;",
        "vs:DECKGL_FILTER_GL_POSITION": `
position += project.viewProjectionMatrix
  * vec4(0.0, 0.0, project_size(instanceWallShares * wallLift.wallM), 0.0);
`,
      },
    };
  }

  override initializeState(this: Layer): void {
    this.getAttributeManager()?.addInstanced({
      instanceWallShares: { size: 1, accessor: "getWallShare" },
    });
  }

  override draw(this: Layer): void {
    const { wallM } = this.props as unknown as { wallM: number };
    this.setShaderModuleProps({ wallLift: { wallM } });
  }
}
