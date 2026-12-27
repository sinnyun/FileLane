import { createElement } from 'react';
import type { FrontendPluginDefinition } from '@core/kernel/types';
import type {
  DeliveryRecord,
  EvolutionKind,
  FolderRule,
  IntelligenceSnapshot,
  ProjectIntelligenceConfig,
} from '@shared/domain';
import { IPC_COMMANDS } from '@shared/protocol';
import { DeliveryModal } from './components/DeliveryModal';
import { FoldModeToolbarButton } from './components/FoldModeToolbarButton';
import { FolderRuleModal } from './components/FolderRuleModal';
import { IntelligenceResultsPanel } from './components/IntelligenceResultsPanel';
import { ProjectCanvasLayer } from './components/ProjectCanvasLayer';
import {
  computeFolderView,
  createEmptyIntelligenceConfig,
  createIntelligenceStore,
  fileStatuses,
  normalizePath,
  removeFolderRule,
  toProjectRelPath,
  upsertFolderRule,
} from './logic/store';
import { featureProjectIntelligenceManifest } from './manifest';
import type { ProjectIntelligenceApi } from './types';

const CHANGE_DEBOUNCE_MS = 400;

export const featureProjectIntelligencePlugin: FrontendPluginDefinition = {
  manifest: featureProjectIntelligenceManifest,
  apply(ctx) {
    ctx.effect(() => {
      const store = createIntelligenceStore();
      const applyConfigUiState = (cfg: ProjectIntelligenceConfig) => {
        store.config = cfg;
        store.foldMode = cfg.foldMode ?? true;
        store.expandedFoldKeys = new Set(cfg.expandedFoldKeys ?? []);
        store.separateMembers = new Set(cfg.separateMembers ?? []);
      };
      const persistedInit = ctx.canvasState.getState().intelligence;
      if (persistedInit) {
        applyConfigUiState(persistedInit);
      }
      let debounceTimer: ReturnType<typeof setTimeout> | null = null;
      let disposed = false;
      let lastAnalyzedRootKey: string | null = null;
      let analyzeSeq = 0;

      const syncConfigToDocument = () => {
        ctx.canvasState.setIntelligenceConfig(store.config);
      };

      const persistUiLayoutState = () => {
        store.config = {
          ...store.config,
          foldMode: store.foldMode,
          expandedFoldKeys: Array.from(store.expandedFoldKeys),
          separateMembers: Array.from(store.separateMembers),
        };
        syncConfigToDocument();
      };

      const pullPersistedConfigIfChanged = () => {
        const persisted = ctx.canvasState.getState().intelligence;
        if (persisted && persisted !== store.config) {
          applyConfigUiState(persisted);
          store.notify();
        } else if (!persisted && store.config.enabled !== undefined) {
          applyConfigUiState(createEmptyIntelligenceConfig());
          store.notify();
        }
      };

      const loadOrAnalyze = async (overrideRootPath?: string): Promise<IntelligenceSnapshot | null> => {
        const rootPath = overrideRootPath ?? ctx.canvasState.getState().rootPath;
        if (!rootPath) {
          return null;
        }
        const seq = ++analyzeSeq;
        lastAnalyzedRootKey = normalizePath(rootPath).toLowerCase();
        try {
          const cached = await ctx.bridge.invoke(IPC_COMMANDS.INTEL_GET_SNAPSHOT, { rootPath });
          if (disposed || seq !== analyzeSeq) {
            return null;
          }
          if (cached) {
            store.snapshot = cached;
            store.analyzing = false;
            store.notify();
            return cached;
          }
        } catch {
          // fall back to full analysis
        }
        if (disposed || seq !== analyzeSeq) {
          return null;
        }
        return analyzeNow(rootPath);
      };

      const analyzeNow = async (overrideRootPath?: string): Promise<IntelligenceSnapshot | null> => {
        const rootPath = overrideRootPath ?? ctx.canvasState.getState().rootPath;
        if (!rootPath) {
          return null;
        }
        const seq = ++analyzeSeq;
        lastAnalyzedRootKey = normalizePath(rootPath).toLowerCase();
        store.analyzing = true;
        store.notify();
        try {
          const snapshot = await ctx.bridge.invoke(IPC_COMMANDS.INTEL_ANALYZE_PROJECT, {
            rootPath,
            config: store.config,
          });
          if (!disposed && seq === analyzeSeq) {
            store.snapshot = snapshot;
          }
          return snapshot;
        } catch {
          return null;
        } finally {
          if (!disposed && seq === analyzeSeq) {
            store.analyzing = false;
            store.notify();
          }
        }
      };

      const folderViews = new Map<string, ReturnType<typeof computeFolderView>>();
      let folderRevision = -1;
      const api: ProjectIntelligenceApi = {
        getSnapshot: () => (store.config.enabled === true ? store.snapshot : null),
        isEnabled: () => store.config.enabled === true,
        setEnabled: async (enabled: boolean) => {
          const nextEnabled = Boolean(enabled);
          if ((store.config.enabled === true) === nextEnabled) {
            return;
          }
          store.config = {
            ...store.config,
            enabled: nextEnabled,
          };
          syncConfigToDocument();
          if (!nextEnabled) {
            if (debounceTimer !== null) {
              clearTimeout(debounceTimer);
              debounceTimer = null;
            }
            analyzeSeq++;
            store.analyzing = false;
            store.canvasDisplayMode = 'spatial';
            store.activeMaterialLens = null;
            store.notify();
            return;
          }
          store.notify();
          const activeRoot = ctx.canvasState.getState().rootPath;
          if (activeRoot) {
            await loadOrAnalyze(activeRoot);
          }
        },
        toggleEnabled: async () => {
          await api.setEnabled(!api.isEnabled());
        },
        isAnalyzing: () => store.analyzing,
        getConfig: () => store.config,
        getDefaultRules: () => store.defaultRules,
        getFoldMode: () => store.foldMode,
        setFoldMode: (enabled) => {
          if (store.foldMode !== enabled) {
            store.foldMode = enabled;
            persistUiLayoutState();
            store.notify();
          }
        },
        toggleFoldMode: () => {
          store.foldMode = !store.foldMode;
          persistUiLayoutState();
          store.notify();
        },
        getCanvasDisplayMode: () => store.canvasDisplayMode,
        setCanvasDisplayMode: (mode) => {
          if (store.canvasDisplayMode !== mode) {
            store.canvasDisplayMode = mode;
            if (mode === 'spatial') store.activeMaterialLens = null;
            store.notify();
          }
          if (mode === 'tracks') {
            const activeRoot = ctx.canvasState.getState().rootPath;
            if (!activeRoot && !store.snapshot) {
              ctx.ui.pushToast('请先打开一个项目或本地文件夹，再查看「物料轨道」', 'info', 2400);
            } else if (activeRoot) {
              if (store.config.enabled !== true) {
                store.config = { ...store.config, enabled: true };
                syncConfigToDocument();
                store.notify();
                void loadOrAnalyze(activeRoot);
              } else if (
                !store.snapshot ||
                normalizePath(store.snapshot.rootPath).toLowerCase() !==
                  normalizePath(activeRoot).toLowerCase() ||
                store.snapshot.totalFiles === 0
              ) {
                void loadOrAnalyze(activeRoot);
              }
            }
          }
        },
        toggleCanvasDisplayMode: () => {
          api.setCanvasDisplayMode(store.canvasDisplayMode === 'tracks' ? 'spatial' : 'tracks');
        },
        getRevision: () => store.revision,
        subscribe: (listener) => {
          store.listeners.add(listener);
          return () => {
            store.listeners.delete(listener);
          };
        },
        getFileStatus: (path) => store.snapshot
          ? fileStatuses(store.snapshot).get(toProjectRelPath(store.snapshot.rootPath, path)) ?? null
          : null,
        getFolderView: (folderAbsPath) => {
          if (!folderAbsPath || store.config.enabled !== true) return null;
          if (folderRevision !== store.revision) {
            folderViews.clear();
            folderRevision = store.revision;
          }
          if (folderViews.has(folderAbsPath)) return folderViews.get(folderAbsPath)!;
          const view = computeFolderView(
            store.snapshot,
            folderAbsPath,
            store.foldMode,
            store.expandedFoldKeys,
            store.activeMaterialLens,
            store.separateMembers,
            store.inspectedFileRelPath,
          );
          folderViews.set(folderAbsPath, view);
          return view;
        },
        isFoldGroupExpanded: (key) => !store.foldMode || store.expandedFoldKeys.has(key),
        getExpandedFoldKeys: () => store.expandedFoldKeys,
        getSeparateMembers: () => store.separateMembers,
        toggleSeparateMember: (key) => {
          const next = new Set(store.separateMembers);
          if (next.has(key)) next.delete(key);
          else next.add(key);
          store.separateMembers = next;
          persistUiLayoutState();
          store.notify();
        },
        toggleFoldGroup: (key) => {
          store.expandedFoldKeys = new Set(store.expandedFoldKeys);
          if (store.expandedFoldKeys.has(key)) {
            store.expandedFoldKeys.delete(key);
          } else {
            store.expandedFoldKeys.add(key);
          }
          persistUiLayoutState();
          store.notify();
        },
        getActiveMaterialLens: () => store.activeMaterialLens,
        setActiveMaterialLens: (name) => {
          if (store.activeMaterialLens !== name) {
            store.activeMaterialLens = name;
            store.notify();
          }
        },
        toggleMaterialLens: (name) => {
          store.activeMaterialLens = store.activeMaterialLens === name ? null : name;
          store.notify();
        },
        openFileInSystemApp: async (relPath: string) => {
          const root = store.snapshot?.rootPath ?? ctx.canvasState.getState().rootPath;
          if (!root) {
            return;
          }
          const sep = root.includes('\\') && !root.startsWith('/') ? '\\' : '/';
          const full = `${root.replace(/[\\/]+$/, '')}${sep}${relPath.replace(/[\\/]+/g, sep)}`;
          try {
            await ctx.bridge.invoke(IPC_COMMANDS.FS_OPEN_ENTRY, { path: full });
          } catch (err) {
            ctx.ui.pushToast(
              `无法打开文件：${err instanceof Error ? err.message : '未知错误'}`,
              'warning',
              2400,
            );
          }
        },
        getInspectedFileRelPath: () => store.inspectedFileRelPath,
        inspectFile: (absOrRelPath) => {
          const next = absOrRelPath
            ? toProjectRelPath(
                store.snapshot?.rootPath ?? ctx.canvasState.getState().rootPath,
                absOrRelPath,
              )
            : null;
          if (store.inspectedFileRelPath !== next) {
            store.inspectedFileRelPath = next;
            store.notify();
          }
        },
        confirmEdge: async (sourceRelPath, targetRelPath, kind?: EvolutionKind) => {
          const rootPath = store.snapshot?.rootPath ?? ctx.canvasState.getState().rootPath;
          const prevConfirmed = store.config.overrides.confirmedEdges.filter(
            (e) => !(e.sourceRelPath === sourceRelPath && e.targetRelPath === targetRelPath),
          );
          const prevRejected = store.config.overrides.rejectedEdges.filter(
            (e) => !(e.sourceRelPath === sourceRelPath && e.targetRelPath === targetRelPath),
          );
          store.config = {
            ...store.config,
            overrides: {
              ...store.config.overrides,
              confirmedEdges: [...prevConfirmed, { sourceRelPath, targetRelPath, kind }],
              rejectedEdges: prevRejected,
            },
          };
          syncConfigToDocument();
          if (!rootPath) {
            store.notify();
            return;
          }
          try {
            const snapshot = await ctx.bridge.invoke(IPC_COMMANDS.INTEL_SET_CONFIG, {
              rootPath,
              config: store.config,
            });
            if (!disposed) {
              store.snapshot = snapshot;
              store.notify();
              ctx.ui.pushToast('已确认该演化关系', 'success', 1600);
            }
          } catch {
            store.notify();
          }
        },
        rejectEdge: async (sourceRelPath, targetRelPath) => {
          const rootPath = store.snapshot?.rootPath ?? ctx.canvasState.getState().rootPath;
          const prevConfirmed = store.config.overrides.confirmedEdges.filter(
            (e) => !(e.sourceRelPath === sourceRelPath && e.targetRelPath === targetRelPath),
          );
          const prevRejected = store.config.overrides.rejectedEdges.filter(
            (e) => !(e.sourceRelPath === sourceRelPath && e.targetRelPath === targetRelPath),
          );
          store.config = {
            ...store.config,
            overrides: {
              ...store.config.overrides,
              confirmedEdges: prevConfirmed,
              rejectedEdges: [...prevRejected, { sourceRelPath, targetRelPath }],
            },
          };
          syncConfigToDocument();
          if (!rootPath) {
            store.notify();
            return;
          }
          try {
            const snapshot = await ctx.bridge.invoke(IPC_COMMANDS.INTEL_SET_CONFIG, {
              rootPath,
              config: store.config,
            });
            if (!disposed) {
              store.snapshot = snapshot;
              store.notify();
              ctx.ui.pushToast('已拒绝并永久屏蔽此推断关系', 'info', 1800);
            }
          } catch {
            store.notify();
          }
        },
        mergeMaterialAlias: async (sourceName, targetName) => {
          const rootPath = store.snapshot?.rootPath ?? ctx.canvasState.getState().rootPath;
          store.config = {
            ...store.config,
            overrides: {
              ...store.config.overrides,
              materialAliases: {
                ...store.config.overrides.materialAliases,
                [sourceName]: targetName,
              },
            },
          };
          syncConfigToDocument();
          if (!rootPath) {
            store.notify();
            return;
          }
          try {
            const snapshot = await ctx.bridge.invoke(IPC_COMMANDS.INTEL_SET_CONFIG, {
              rootPath,
              config: store.config,
            });
            if (!disposed) {
              store.snapshot = snapshot;
              store.notify();
              ctx.ui.pushToast(`已合并「${sourceName}」→「${targetName}」`, 'success', 1800);
            }
          } catch {
            store.notify();
          }
        },
        dismissMaterialAlias: async (sourceName) => {
          const rootPath = store.snapshot?.rootPath ?? ctx.canvasState.getState().rootPath;
          const nextIgnored = store.config.overrides.ignoredMaterials.includes(sourceName)
            ? store.config.overrides.ignoredMaterials
            : [...store.config.overrides.ignoredMaterials, sourceName];
          store.config = {
            ...store.config,
            overrides: {
              ...store.config.overrides,
              ignoredMaterials: nextIgnored,
            },
          };
          syncConfigToDocument();
          if (!rootPath) {
            store.notify();
            return;
          }
          try {
            const snapshot = await ctx.bridge.invoke(IPC_COMMANDS.INTEL_SET_CONFIG, {
              rootPath,
              config: store.config,
            });
            if (!disposed) {
              store.snapshot = snapshot;
              store.notify();
            }
          } catch {
            store.notify();
          }
        },
        getRuleModalTarget: () => store.ruleModalTarget,
        openRuleModal: (folderAbsPath, title) => {
          const rootPath = store.snapshot?.rootPath ?? ctx.canvasState.getState().rootPath;
          const folderRelPath = toProjectRelPath(rootPath, folderAbsPath);
          store.ruleModalTarget = { folderAbsPath, folderRelPath, title };
          store.notify();
        },
        closeRuleModal: () => {
          if (store.ruleModalTarget !== null) {
            store.ruleModalTarget = null;
            store.notify();
          }
        },
        setSnapshot: (snapshot) => {
          store.snapshot = snapshot;
          if (snapshot !== null && store.config.enabled !== true) {
            store.config = { ...store.config, enabled: true };
          }
          store.notify();
        },
        setDefaultRules: (rules) => {
          store.defaultRules = rules;
          store.notify();
        },
        analyzeNow,
        getDeliveryModalTarget: () => store.deliveryModalTarget,
        openDeliveryModal: (relPaths, title) => {
          store.deliveryModalTarget = { relPaths, title };
          store.notify();
        },
        closeDeliveryModal: () => {
          if (store.deliveryModalTarget !== null) {
            store.deliveryModalTarget = null;
            store.notify();
          }
        },
        getVersionPeekTarget: () => store.versionPeekTarget,
        openVersionPeek: (target) => {
          store.versionPeekTarget = target;
          store.notify();
        },
        closeVersionPeek: () => {
          if (store.versionPeekTarget !== null) {
            store.versionPeekTarget = null;
            store.notify();
          }
        },
        getRecentRecipients: () => {
          const seen = new Set<string>();
          const out: string[] = [];
          for (let i = store.config.deliveries.length - 1; i >= 0; i -= 1) {
            const name = store.config.deliveries[i]!.recipient.trim();
            if (name && !seen.has(name)) {
              seen.add(name);
              out.push(name);
              if (out.length >= 6) {
                break;
              }
            }
          }
          return out;
        },
        recordDelivery: async ({ kind, recipient, note, relPaths }) => {
          if (relPaths.length === 0) {
            return null;
          }
          const fileByRel = new Map(
            (store.snapshot?.files ?? []).map((f) => [f.relPath, f]),
          );
          const now = Date.now();
          const record: DeliveryRecord = {
            id: `del-${now}-${Math.floor(Math.random() * 1000)}`,
            kind,
            sentAt: new Date(now).toISOString(),
            recipient,
            ...(note ? { note } : {}),
            files: relPaths.map((relPath) => {
              const info = fileByRel.get(relPath);
              return {
                relPath,
                mtimeMs: info?.mtimeMs ?? now,
                size: info?.size ?? 0,
              };
            }),
          };
          store.config = {
            ...store.config,
            deliveries: [...store.config.deliveries, record],
          };
          syncConfigToDocument();
          const rootPath = store.snapshot?.rootPath ?? ctx.canvasState.getState().rootPath;
          if (!rootPath) {
            store.notify();
            return record;
          }
          try {
            const snapshot = await ctx.bridge.invoke(IPC_COMMANDS.INTEL_SET_CONFIG, {
              rootPath,
              config: store.config,
            });
            if (!disposed) {
              store.snapshot = snapshot;
              store.notify();
              ctx.ui.pushToast(`已记录发出给「${recipient}」(${relPaths.length} 个文件)`, 'success', 2000);
            }
          } catch {
            store.notify();
          }
          return record;
        },
        applyFolderRuleForProject: async (rule: FolderRule) => {
          const rootPath = store.snapshot?.rootPath ?? ctx.canvasState.getState().rootPath;
          store.config = {
            ...store.config,
            folderRules: upsertFolderRule(store.config.folderRules, rule),
          };
          syncConfigToDocument();
          if (!rootPath) {
            store.notify();
            return;
          }
          try {
            const snapshot = await ctx.bridge.invoke(IPC_COMMANDS.INTEL_SET_CONFIG, {
              rootPath,
              config: store.config,
            });
            if (!disposed) {
              store.snapshot = snapshot;
              store.notify();
              ctx.ui.pushToast(`已更新「${rule.pattern}」目录规则`, 'success', 1800);
            }
          } catch {
            store.notify();
          }
        },
        applyFolderRuleAsGlobalDefault: async (rule: FolderRule) => {
          const nextDefaults = upsertFolderRule(store.defaultRules, rule);
          try {
            const saved = await ctx.bridge.invoke(IPC_COMMANDS.INTEL_SET_DEFAULT_RULES, {
              rules: nextDefaults,
            });
            if (!disposed) {
              store.defaultRules = saved;
              store.notify();
              await analyzeNow();
              ctx.ui.pushToast(`已将「${rule.pattern}」设为全局默认规则`, 'success', 2000);
            }
          } catch {
            // keep previous state on IPC failure
          }
        },
        clearFolderRuleOverride: async (pattern: string) => {
          const rootPath = store.snapshot?.rootPath ?? ctx.canvasState.getState().rootPath;
          store.config = {
            ...store.config,
            folderRules: removeFolderRule(store.config.folderRules, pattern),
          };
          syncConfigToDocument();
          if (!rootPath) {
            store.notify();
            return;
          }
          try {
            const snapshot = await ctx.bridge.invoke(IPC_COMMANDS.INTEL_SET_CONFIG, {
              rootPath,
              config: store.config,
            });
            if (!disposed) {
              store.snapshot = snapshot;
              store.notify();
              ctx.ui.pushToast(`已清除「${pattern}」的局部规则覆盖`, 'info', 1800);
            }
          } catch {
            store.notify();
          }
        },
      };

      ctx.provide('projectIntelligence', null);
      ctx.set('projectIntelligence', api);

      // Load user's global default folder rules once.
      void ctx.bridge
        .invoke(IPC_COMMANDS.INTEL_GET_DEFAULT_RULES, undefined)
        .then((rules) => {
          if (!disposed && Array.isArray(rules)) {
            store.defaultRules = rules;
            store.notify();
          }
        })
        .catch(() => {
          // ignore in mock/offline mode
        });

      const disposers: Array<() => void> = [
        ctx.on('intel:snapshot-ready', ({ rootPath, snapshot }) => {
          const activeRoot = ctx.canvasState.getState().rootPath;
          if (!activeRoot || normalizePath(activeRoot).toLowerCase() === normalizePath(rootPath).toLowerCase()) {
            store.snapshot = snapshot;
            if (store.config.enabled !== true) {
              store.config = { ...store.config, enabled: true };
            }
            store.notify();
          }
        }),
        ctx.on('fs:items-changed', ({ rootPath }) => {
          if (store.config.enabled !== true) {
            return;
          }
          const activeRoot = ctx.canvasState.getState().rootPath;
          if (!activeRoot || normalizePath(activeRoot).toLowerCase() !== normalizePath(rootPath).toLowerCase()) {
            return;
          }
          if (debounceTimer !== null) {
            clearTimeout(debounceTimer);
          }
          debounceTimer = setTimeout(() => {
            debounceTimer = null;
            if (!disposed && store.config.enabled === true) {
              void analyzeNow(rootPath);
            }
          }, CHANGE_DEBOUNCE_MS);
        }),
        ctx.ui.registerCanvasOverlay({
          id: `${featureProjectIntelligenceManifest.id}-track-board`,
          order: 30,
          space: 'world',
          component: ProjectCanvasLayer,
        }),
        ctx.ui.registerToolbarAction({
          id: `${featureProjectIntelligenceManifest.id}-fold-mode`,
          label: '精简',
          order: 35,
          render: () => createElement(FoldModeToolbarButton, { api }),
        }),
        ctx.ui.registerSidebarPanel({
          id: `${featureProjectIntelligenceManifest.id}-results`,
          title: '分析结果',
          order: 20,
          component: IntelligenceResultsPanel,
        }),
        ctx.ui.registerOmniModal({
          id: `${featureProjectIntelligenceManifest.id}-folder-rule-modal`,
          order: 40,
          component: FolderRuleModal,
        }),
        ctx.on('workspace:switched', () => {
          pullPersistedConfigIfChanged();
        }),
        ctx.on('canvas:items-added', () => {
          pullPersistedConfigIfChanged();
        }),
        ctx.canvasState.subscribeNonViewport(() => {
          pullPersistedConfigIfChanged();
          const activeRoot = ctx.canvasState.getState().rootPath;
          const nextKey = activeRoot ? normalizePath(activeRoot).toLowerCase() : null;
          if (nextKey !== lastAnalyzedRootKey) {
            if (debounceTimer !== null) {
              clearTimeout(debounceTimer);
              debounceTimer = null;
            }
            analyzeSeq++;
            store.analyzing = false;
            lastAnalyzedRootKey = nextKey;
            if (nextKey === null) {
              store.snapshot = null;
              store.notify();
            } else {
              if (
                store.snapshot &&
                normalizePath(store.snapshot.rootPath).toLowerCase() !== nextKey
              ) {
                store.snapshot = null;
                store.notify();
              }
              if (store.config.enabled === true) {
                void loadOrAnalyze(activeRoot!);
              }
            }
          }
        }),
        ctx.ui.registerOmniModal({
          id: `${featureProjectIntelligenceManifest.id}-delivery-modal`,
          order: 41,
          component: DeliveryModal,
        }),
        ctx.ui.registerContextMenuItem({
          id: 'intel-record-delivery',
          label: '记录发出 / 客户确认…',
          order: 28,
          group: 'utility',
          when: ({ items }) =>
            items.length > 0 &&
            items.every(
              (it) =>
                (it.kind === 'file' || it.kind === 'image' || it.kind === 'archive') &&
                typeof it.sourcePath === 'string' &&
                it.sourcePath.length > 0,
            ),
          onSelect: (targetIds) => {
            const rootPath = store.snapshot?.rootPath ?? ctx.canvasState.getState().rootPath;
            const stateItems = ctx.canvasState.getState().items;
            const relPaths: string[] = [];
            let firstTitle = '文件';
            for (const id of targetIds) {
              const item = stateItems.get(id);
              if (item?.sourcePath) {
                if (relPaths.length === 0) {
                  firstTitle = item.title;
                }
                relPaths.push(toProjectRelPath(rootPath, item.sourcePath));
              }
            }
            if (relPaths.length > 0) {
              api.openDeliveryModal(
                relPaths,
                relPaths.length === 1 ? firstTitle : `${relPaths.length} 个文件`,
              );
            }
          },
        }),
        ctx.ui.registerContextMenuItem({
          id: 'intel-folder-rule',
          label: '文件夹规则（角色/不推断）',
          order: 27,
          group: 'container',
          when: ({ items }) =>
            items.length === 1 &&
            (items[0]!.kind === 'folder' || items[0]!.kind === 'group') &&
            typeof items[0]!.sourcePath === 'string' &&
            items[0]!.sourcePath.length > 0,
          onSelect: (targetIds) => {
            const id = targetIds[0];
            if (!id) {
              return;
            }
            const item = ctx.canvasState.getState().items.get(id);
            if (item?.sourcePath) {
              api.openRuleModal(item.sourcePath, item.title);
            }
          },
        }),
      ];

      const handleKeyDown = (event: KeyboardEvent) => {
        if (event.key === 'Escape') {
          if (store.versionPeekTarget !== null) {
            store.versionPeekTarget = null;
            store.notify();
            return;
          }
          if (store.activeMaterialLens !== null) {
            store.activeMaterialLens = null;
            store.notify();
          }
        }
      };
      if (typeof window !== 'undefined') {
        window.addEventListener('keydown', handleKeyDown);
      }

      if (ctx.canvasState.getState().rootPath && store.config.enabled === true) {
        void loadOrAnalyze();
      }

      return () => {
        disposed = true;
        if (typeof window !== 'undefined') {
          window.removeEventListener('keydown', handleKeyDown);
        }
        if (debounceTimer !== null) {
          clearTimeout(debounceTimer);
          debounceTimer = null;
        }
        for (const dispose of disposers) {
          dispose();
        }
        store.listeners.clear();
        try {
          ctx.set('projectIntelligence', null);
        } catch {
          // ignore if context already disposed
        }
      };
    });
  },
};

export { featureProjectIntelligenceManifest } from './manifest';
export {
  buildStageTrackColumns,
  computeFolderView,
  createEmptyIntelligenceConfig,
  createIntelligenceStore,
  groupMaterialStageFiles,
  removeFolderRule,
  toProjectRelPath,
  upsertFolderRule,
} from './logic/store';
export { DeliveryModal } from './components/DeliveryModal';
export { FoldModeToolbarButton } from './components/FoldModeToolbarButton';
export { FolderRuleModal } from './components/FolderRuleModal';
export { IntelligenceResultsPanel } from './components/IntelligenceResultsPanel';
export { MaterialProgressList } from './components/MaterialProgressList';
export { MaterialTrackBoard } from './components/MaterialTrackBoard';
export { VersionStackPeekPopover } from './components/VersionStackPeekPopover';
export { POLICY_LABELS, WORK_STAGE_LABELS } from './types';
export type {
  CanvasDisplayMode,
  DeliveryModalTarget,
  FileStatusInfo,
  FolderFoldView,
  MaterialTrackRowData,
  ProjectIntelligenceApi,
  RecordDeliveryInput,
  RuleModalTarget,
  StageColumnData,
  TrackStageFile,
  VersionPeekTarget,
} from './types';
