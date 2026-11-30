'use client';
import dynamic from 'next/dynamic';

const Experience=dynamic(()=>import('../src/ImmersiveExperience.jsx'),{
    ssr:false,
    loading:()=> <div className="scene-loading" role="status" aria-label="3D 화면 준비 중"/>,
});
export default function ExperienceClient(){return <Experience/>;}
