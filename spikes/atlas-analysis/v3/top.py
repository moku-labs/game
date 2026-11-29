import json, collections, re, os
S=os.path.dirname(os.path.abspath(__file__))
w=json.load(open(S+"/waste.json"))
kn=[e for e in w if e["src"]!="none"]
kn.sort(key=lambda e:-e["waste2.0"])
print("top single pictures by waste at 2 px/unit")
for e in kn[:45]:
    t=e.get("typ"); print(f"  {e['key']:42s} {e['w']:4d}x{e['h']:<4d} {e['mb']:5.1f}MB dens {e['dens']:5.2f} need {e['need2.0'][0]}x{e['need2.0'][1]} waste {e['waste2.0']:5.2f} | {e['src']:7s} {e['cp']} {e['view']} du={e['du']} typ={t and (t['du'],t['n'],t['total'])}")
