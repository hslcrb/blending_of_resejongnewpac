import math
from pathlib import Path
import sys
import unittest
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from jongno_facade_relief import bake_triangle

class FacadeReliefTests(unittest.TestCase):
    xyz = ((0,0,0),(0,2,0),(0,0,2))
    uv = ((0,0),(1,0),(0,1))
    normal = (1,0,0)
    def test_recess_is_ordinary_mesh_and_outline_does_not_move(self):
        verts, faces, changed = bake_triangle(self.xyz,self.uv,self.normal,8,0.08,lambda u,v: 0.1 if 0.2<u<0.4 else 0.8)
        self.assertEqual(len(faces),64)
        self.assertGreater(changed,0)
        self.assertLess(min(x for x,_,_ in verts),-0.01)
        self.assertTrue(all(-0.08<=x<=0.08 for x,_,_ in verts))
        self.assertTrue(all(x==0 for x,y,z in verts if min(y,z,2-y-z)<1e-9))
        # Indices describe nondegenerate oriented triangles.
        for a,b,c in faces:
            ay,az=verts[a][1:]; by,bz=verts[b][1:]; cy,cz=verts[c][1:]
            self.assertGreater((by-ay)*(cz-az)-(bz-az)*(cy-ay),0)
    def test_flat_image_has_no_steps_and_does_not_expand_mesh(self):
        v,f,n=bake_triangle(self.xyz,self.uv,self.normal,8,0.08,lambda u,v:0.3)
        self.assertEqual((v,f,n),(list(self.xyz),[(0,1,2)],0))
    def test_nonfinite_input_rejected(self):
        with self.assertRaises(ValueError):
            bake_triangle(self.xyz,self.uv,self.normal,8,0.08,lambda u,v:float('nan'))

if __name__=='__main__':
    unittest.main()
