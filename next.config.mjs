import {fileURLToPath} from 'node:url';
const projectRoot=fileURLToPath(new URL('.',import.meta.url));
/** The browser receives only public model URLs. VWorld keys stay in local scripts. */
const nextConfig={
    turbopack:{root:projectRoot},
    outputFileTracingRoot:projectRoot,
    outputFileTracingExcludes:{'/*':['./.env*','./.vworld-cache/**/*','./blender_work/**/*','./backups/**/*']},
    reactStrictMode:true,
    poweredByHeader:false,
    async headers(){return [{source:'/model/:path*',headers:[{key:'Cache-Control',value:'public, max-age=300'}]}];},
};
export default nextConfig;
