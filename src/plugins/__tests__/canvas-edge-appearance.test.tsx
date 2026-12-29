import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { getBezierPath, getSmoothStepPath, getStraightPath, Position } from '@xyflow/react';
import { FrontendKernel } from '@core/kernel';
import { setCanvasEdgeAppearance } from '@core/services/canvasEdgeAppearance';
import type { CanvasItem, CanvasRelation } from '@shared/domain';
import {
  CANVAS_EDGE_APPEARANCE_KEY, CANVAS_EDGE_DASH_PATTERN, DEFAULT_CANVAS_EDGE_APPEARANCE,
  canvasEdgeAppearance, edgeDashPattern, readCanvasEdgeAppearance, type ExplicitCanvasEdgeRoute,
} from '@shared/edgeAppearance';
import { toFlowEdges } from '../workspace-reactflow/logic/converters';
import { routeCanvasEdge, previewConnectionLineType } from '../workspace-reactflow/logic/edgeAppearanceGeometry';
import { AppearanceEdgeView } from '../workspace-reactflow/components/WorkspaceEdges';
import { EdgeAppearanceToolbar } from '../workspace-reactflow/components/EdgeAppearanceToolbar';
import { relationCurve, routeWorkbenchRelation } from '../feature-lineage-tracker/logic/workbenchRelationModel';

const source={x:0,y:0,side:'right' as const},target={x:300,y:118,side:'left' as const};
const xy={sourceX:source.x,sourceY:source.y,sourcePosition:Position.Right,targetX:target.x,targetY:target.y,targetPosition:Position.Left};
const routes=['polyline','rounded','curve','straight'] as const;
const item=(id:string,x:number):CanvasItem=>({
  id,kind:'note',title:id,sourcePath:null,archiveSource:null,mimeType:null,position:{x,y:60},
  size:{width:120,height:90},rotation:0,zIndex:1,parentGroupId:null,displayUrl:null,loadedLod:'lod0',metadata:{},
});
const relation:CanvasRelation={id:'r',sourceId:'a',targetId:'b',kind:'reference',label:'unchanged',sourceHandle:'out',targetHandle:'in'};
afterEach(cleanup);

describe('project-scoped canvas edge appearance',()=>{
  it('uses four genuinely different installed-engine paths with exact endpoints and shared cross-partition geometry',()=>{
    const expected={
      polyline:getSmoothStepPath({...xy,borderRadius:0}),
      rounded:getSmoothStepPath({...xy,borderRadius:12}),
      curve:getBezierPath(xy),
      straight:getStraightPath(xy),
    };
    const geometries=routes.map(route=>{
      const result=routeCanvasEdge(route,source,target);
      expect(result).toEqual({path:expected[route][0],centerX:expected[route][1],centerY:expected[route][2]});
      const numbers=[...result.path.matchAll(/-?\d+(?:\.\d+)?/g)].map(m=>Number(m[0]));
      expect(numbers.slice(0,2)).toEqual([source.x,source.y]);
      expect(numbers.slice(-2)).toEqual([target.x,target.y]);
      expect(routeWorkbenchRelation(route,source,target,routeCanvasEdge)).toEqual(result);
      return result;
    });
    expect(new Set(geometries.map(result=>result.path)).size).toBe(4);
    expect(geometries[1]!.path).toContain('Q');
    expect(geometries[2]!.path).toContain('C');
    expect(geometries[3]!.path.match(/L/g)).toHaveLength(1);
    expect(routeWorkbenchRelation('default',source,target,routeCanvasEdge).path).toBe(relationCurve(source,target));
    expect(routes.map(previewConnectionLineType)).toEqual(['step','smoothstep','default','straight']);
  });

  it('preserves legacy route, semantic type, markers, exact handles and relation identity; dash is independent',()=>{
    const graph=new Map([['r',relation]]);
    const legacy=toFlowEdges(graph);
    expect(legacy[0]!.type).toBe('smartStep');
    expect(toFlowEdges(graph,'orthogonal')[0]!.type).toBe('orthogonal');
    for(const route of routes){
      for(const dashed of [false,true]){
        const edge=toFlowEdges(graph,'orthogonal',{appearance:canvasEdgeAppearance(route,dashed)})[0]!;
        expect(edge.type).toBe('appearance');
        expect(edge).toMatchObject({id:relation.id,source:relation.sourceId,target:relation.targetId,
          sourceHandle:relation.sourceHandle,targetHandle:relation.targetHandle,label:relation.label,
          markerEnd:legacy[0]!.markerEnd,data:{kind:relation.kind,relationId:relation.id,label:relation.label,appearanceRoute:route}});
        expect(edge.style?.stroke).toBe(legacy[0]!.style?.stroke);
        expect(edge.style?.strokeDasharray).toBe(dashed?CANVAS_EDGE_DASH_PATTERN:undefined);
      }
    }
    expect(toFlowEdges(graph,undefined,{appearance:canvasEdgeAppearance('default',true)})[0]!.type)
      .toBe(legacy[0]!.type);
    expect(edgeDashPattern(canvasEdgeAppearance('rounded',false),'5 4')).toBe('5 4');
    expect(edgeDashPattern(canvasEdgeAppearance('rounded',true),'5 4')).toBe('5 4');
    expect(graph.get('r')).toBe(relation);
  });

  it('draws the visible SVG edge and full hit geometry with the same route, unchanged arrow, and only visible dash',()=>{
    const view=render(<svg><AppearanceEdgeView id="r" source="a" target="b" type="appearance"
      {...xy} selected={false} data={{kind:'reference',relationId:'r',label:null,appearanceRoute:'rounded'}}
      markerEnd="url(#arrow)" interactionWidth={22}
      style={{stroke:'#fbbf24',strokeWidth:1.75,strokeDasharray:CANVAS_EDGE_DASH_PATTERN}}/></svg>);
    const path=()=>view.container.querySelector<SVGPathElement>('.react-flow__edge-path')!;
    const hit=()=>view.container.querySelector<SVGPathElement>('.react-flow__edge-interaction')!;
    expect(path().getAttribute('d')).toBe(routeCanvasEdge('rounded',source,target).path);
    expect(hit().getAttribute('d')).toBe(path().getAttribute('d'));
    expect(hit().getAttribute('stroke-width')).toBe('22');
    expect(path().getAttribute('marker-end')).toBe('url(#arrow)');
    expect(path().style.strokeDasharray).toBe(CANVAS_EDGE_DASH_PATTERN);
    expect(hit().style.strokeDasharray).toBe('');
    const rerender=(route:ExplicitCanvasEdgeRoute)=>view.rerender(<svg><AppearanceEdgeView id="r" source="a" target="b" type="appearance"
      {...xy} selected={false} data={{kind:'reference',relationId:'r',label:null,appearanceRoute:route}}
      markerEnd="url(#arrow)" interactionWidth={22} style={{stroke:'#fbbf24',strokeWidth:1.75}}/></svg>);
    for(const route of routes){
      rerender(route);
      expect(path().getAttribute('d')).toBe(routeCanvasEdge(route,source,target).path);
      expect(hit().getAttribute('d')).toBe(path().getAttribute('d'));
      expect(path().style.strokeDasharray).toBe('');
    }
  });

  it('stores appearance once per workspace, restores on project switch/reload without changing graph, selection or camera',()=>{
    const kernel=new FrontendKernel();
    try{
      const base=kernel.state.toWorkspaceDocument();
      const aDoc={...base,name:'A',rootPath:'C:/A',items:[item('a',0),item('b',250)],relations:[relation],
        extensions:{otherPlugin:{version:9}}};
      const bDoc={...base,name:'B',rootPath:'D:/B',items:[],relations:[]};
      kernel.state.loadWorkspaceDocument(aDoc);
      kernel.state.setSelection(['a']);
      const prior=kernel.state.getState();
      const view=render(<EdgeAppearanceToolbar ctx={kernel.ctx}/>);
      const route=view.getByTestId('canvas-edge-route');
      const dash=view.getByTestId('canvas-edge-dash');
      expect(route).toHaveValue('default');expect(dash).toHaveAttribute('aria-pressed','false');
      fireEvent.change(route,{target:{value:'rounded'}});
      fireEvent.click(dash);
      expect(readCanvasEdgeAppearance(kernel.state.getState().extensions)).toEqual(canvasEdgeAppearance('rounded',true));
      const after=kernel.state.getState();
      expect(after.items).toBe(prior.items);expect(after.relations).toBe(prior.relations);
      expect(after.viewport).toBe(prior.viewport);expect(after.selection).toBe(prior.selection);
      expect(after.extensions?.otherPlugin).toEqual({version:9});
      const saved=JSON.parse(JSON.stringify(kernel.state.toWorkspaceDocument()));
      expect(saved.extensions[CANVAS_EDGE_APPEARANCE_KEY]).toEqual({version:1,route:'rounded',dashed:true});
      act(()=>kernel.state.loadWorkspaceDocument(bDoc));
      expect(route).toHaveValue('default');expect(dash).toHaveAttribute('aria-pressed','false');
      act(()=>setCanvasEdgeAppearance(kernel.state,{route:'straight',dashed:false}));
      expect(route).toHaveValue('straight');
      act(()=>kernel.state.loadWorkspaceDocument(saved));
      expect(route).toHaveValue('rounded');expect(dash).toHaveAttribute('aria-pressed','true');
      expect(kernel.state.getState().relations.get('r')).toEqual(relation);
      expect(kernel.state.getState().items.get('a')?.position).toEqual(item('a',0).position);
      expect(readCanvasEdgeAppearance(undefined)).toBe(DEFAULT_CANVAS_EDGE_APPEARANCE);
      expect(readCanvasEdgeAppearance({[CANVAS_EDGE_APPEARANCE_KEY]:{version:99,route:'straight',dashed:true}}))
        .toBe(DEFAULT_CANVAS_EDGE_APPEARANCE);
    }finally{kernel.dispose();}
  });
});
