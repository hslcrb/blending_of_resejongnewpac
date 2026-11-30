import ExperienceClient from './ExperienceClient.jsx';

export const dynamic='force-dynamic';
export default function Page(){return <div className="scene-shell" data-rendered-at={new Date().toISOString()}><ExperienceClient/></div>;}
