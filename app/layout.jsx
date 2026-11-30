import './globals.css';

export const metadata={title:'세종 · 종로의 공간',description:'세종문화회관에서 종로의 거리와 지형을 자유롭게 둘러보는 3D 공간.'};
export const viewport={width:'device-width',initialScale:1,viewportFit:'cover',themeColor:'#a9c7d7'};
export default function RootLayout({children}){return <html lang="ko"><body>{children}</body></html>;}
