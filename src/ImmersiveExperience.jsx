'use client';

import React,{useEffect,useRef,useState} from 'react';
import {BuildingViewer} from './main.jsx';
import {createNationalMapSource} from './nationalMapLayers.js';
import {createNationalRoadSource} from './nationalRoadTiles.js';
import './immersiveWalk.css';

const noop=()=>{};
const empty=Object.freeze([]);
const view=Object.freeze({name:'perspective'});
const directions=[['forward','↑','앞으로'],['left','←','왼쪽으로'],['back','↓','뒤로'],['right','→','오른쪽으로']];

function WalkPad({viewerRef}) {
    return <div className="immersive-walk-pad" role="group" aria-label="보행 방향">
        {directions.map(([direction,icon,label])=>{
            const hold=down=>viewerRef.current?.setHeld(direction,down);
            return <button type="button" aria-label={label} key={direction}
                onPointerDown={event=>{
                    if(event.button!==0)return;
                    event.preventDefault();
                    event.currentTarget.setPointerCapture(event.pointerId);
                    hold(true);
                }}
                onPointerUp={()=>hold(false)} onPointerCancel={()=>hold(false)} onLostPointerCapture={()=>hold(false)}
                onKeyDown={event=>{if(event.key===' '||event.key==='Enter'){event.preventDefault();hold(true);}}}
                onKeyUp={event=>{if(event.key===' '||event.key==='Enter')hold(false);}}
                onBlur={()=>hold(false)}>
                {icon}
            </button>;
        })}
    </div>;
}

export default function ImmersiveExperience() {
    const viewerRef=useRef(null),sources=useRef(null);
    const [status,setStatus]=useState('loading');
    const [walkMode,setWalkMode]=useState('orbit');
    const [streetStatus,setStreetStatus]=useState('idle');
    useEffect(()=>{
        const shortcut=event=>{
            if(event.defaultPrevented||event.target?.closest?.('input, textarea, select, [contenteditable]'))return;
            if(['KeyF','KeyH','Escape'].includes(event.code))viewerRef.current?.handleKeyDown(event);
        };
        window.addEventListener('keydown',shortcut);
        return ()=>window.removeEventListener('keydown',shortcut);
    },[]);
    if(!sources.current)sources.current={national:createNationalMapSource(),roads:createNationalRoadSource({maxCache:4})};
    return <main className="immersive-experience" data-viewer-state={status}>
        <BuildingViewer immersive skyMode="day" mode="orbit" view={view} viewerRef={viewerRef}
            area="local" sight={false} magnifier={false} mapProvider={null} boundaries={false} allRegions={false}
            nationalSource={sources.current.national} nationalLayers={empty} roadSource={sources.current.roads} roadLayers={empty} roadMode="off"
            onStatusChange={setStatus} onWeatherChange={noop} onAreaStatus={noop} onStart={noop} onInspection={noop}
            onInspectionState={noop} onProjection={noop} onMapStatus={noop} onGeographyStatus={noop}
            onNationalStatus={noop} onRoadStatus={noop} onTheatreState={noop} onWalkModeChange={setWalkMode} onStreetWalkStatus={setStreetStatus}/>
        {status==='loading'&&<div className="scene-loading" role="status" aria-label="종로의 공간을 불러오는 중"/>}
        {status==='error'&&<div className="scene-error" role="alert">3D 화면을 열지 못했습니다. WebGL을 사용할 수 있는 브라우저에서 새로고침해 주세요.</div>}
        {status==='ready'&&<div className="immersive-walk-tools" role="group" aria-label="시점 전환">
            <button type="button" onClick={()=>{
                if(walkMode==='walk')viewerRef.current?.setMode('orbit');
                else if(streetStatus==='loading')viewerRef.current?.cancelStreetWalk();
                else if(streetStatus==='unavailable')viewerRef.current?.setMode('walk');
                else viewerRef.current?.walkFromView();
            }}>
                {walkMode==='walk'?'자유 시점으로':streetStatus==='loading'?'걷기 취소':streetStatus==='unavailable'?'회관에서 걷기':'여기에서 걷기'}
            </button>
            {walkMode==='walk'&&<p className="immersive-walk-message" role="status">WASD 또는 방향 버튼으로 이동 · 드래그로 둘러보기</p>}
            {streetStatus==='loading'&&<p className="immersive-walk-message" role="status">가까운 보행 지면을 찾는 중…</p>}
            {streetStatus==='unavailable'&&<p className="immersive-walk-message" role="status">이 위치의 보행 지면을 확인할 수 없습니다.</p>}
        </div>}
        {walkMode==='walk'&&<WalkPad viewerRef={viewerRef}/>}
        <p className="visually-hidden">드래그 회전, 오른쪽 드래그로 시점 이동, 스크롤 확대. F로 걷기 전환, WASD로 이동, Escape로 자유 시점, H로 처음 시점.</p>
    </main>;
}
