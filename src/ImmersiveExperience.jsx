'use client';

import React,{useRef,useState} from 'react';
import {BuildingViewer} from './main.jsx';
import {createNationalMapSource} from './nationalMapLayers.js';
import {createNationalRoadSource} from './nationalRoadTiles.js';

const noop=()=>{};
const empty=Object.freeze([]);
const view=Object.freeze({name:'perspective'});

export default function ImmersiveExperience() {
    const viewerRef=useRef(null),sources=useRef(null);
    const [status,setStatus]=useState('loading');
    if(!sources.current)sources.current={national:createNationalMapSource(),roads:createNationalRoadSource({maxCache:4})};
    return <main className="immersive-experience" data-viewer-state={status}>
        <BuildingViewer immersive skyMode="day" mode="orbit" view={view} viewerRef={viewerRef}
            area="local" sight={false} magnifier={false} mapProvider={null} boundaries={false} allRegions={false}
            nationalSource={sources.current.national} nationalLayers={empty} roadSource={sources.current.roads} roadLayers={empty} roadMode="off"
            onStatusChange={setStatus} onWeatherChange={noop} onAreaStatus={noop} onStart={noop} onInspection={noop}
            onInspectionState={noop} onProjection={noop} onMapStatus={noop} onGeographyStatus={noop}
            onNationalStatus={noop} onRoadStatus={noop} onTheatreState={noop}/>
        {status==='loading'&&<div className="scene-loading" role="status" aria-label="종로의 공간을 불러오는 중"/>}
        {status==='error'&&<div className="scene-error" role="alert">3D 화면을 열지 못했습니다. WebGL을 사용할 수 있는 브라우저에서 새로고침해 주세요.</div>}
        <p className="visually-hidden">드래그 회전, 오른쪽 드래그 이동, 스크롤 확대. F를 누르면 회관 걷기, WASD 이동, Escape로 돌아보기, H로 처음 시점.</p>
    </main>;
}
