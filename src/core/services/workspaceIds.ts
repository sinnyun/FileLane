export const workspaceLabels = { browse: '浏览', project: '项目', library: '项目库', archive: '资产库', studio: '工作室' } as const;
export type WorkspaceId = keyof typeof workspaceLabels;
export const workspaceIds = Object.keys(workspaceLabels) as WorkspaceId[];
