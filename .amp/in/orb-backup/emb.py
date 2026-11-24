import json, urllib.request, yaml, numpy as np, time
from sklearn.linear_model import LogisticRegression
turns = yaml.safe_load(open('docs/route-eval/turns.yaml'))['turns']
INS = "Instruct: Classify how a coding assistant should handle this request: answered by a program (deterministic), a yes/no judgement about given text (decision), or open-ended work (llm)\nQuery: "
def emb(texts):
    b=json.dumps({"input":[INS+t for t in texts]}).encode()
    r=json.load(urllib.request.urlopen(urllib.request.Request("http://localhost:8092/v1/embeddings",b,{"content-type":"application/json"})))
    X=np.array([d['embedding'] for d in r['data']]); return X/np.linalg.norm(X,axis=1,keepdims=True)
t0=time.time(); X=emb([t['text'] for t in turns]); print('embed secs',round(time.time()-t0,1))
y=np.array([t['route'] for t in turns])
for C in [64]:
  for cut in [0.6,0.7,0.8]:
    ok=0; bad=0; miss=[]
    for i in range(len(turns)):
        m=np.ones(len(turns),bool); m[i]=False
        clf=LogisticRegression(C=C,max_iter=2000).fit(X[m],y[m])
        p=clf.predict_proba(X[i:i+1])[0]; k=p.argmax(); top=clf.classes_[k]
        eff= top if p[k]>=cut else 'llm'
        ok+= eff==y[i]; bad+= (y[i]=='llm' and eff!='llm')
        if eff!=y[i]: miss.append(f"{turns[i]['id']}:{top}:{p[k]:.2f}")
    print(f"C={C} cut={cut} correct {ok}/36 llm-elsewhere {bad} miss {miss}")
print('--- knn')
S=X@X.T
for k in [3,5,7]:
  for temp in [0.05,0.1]:
    for cut in [0.6,0.7]:
      ok=bad=0
      for i in range(len(turns)):
        s=S[i].copy(); s[i]=-9; idx=np.argsort(-s)[:k]
        w=np.exp(s[idx]/temp); p={}
        for j,wj in zip(idx,w): p[y[j]]=p.get(y[j],0)+wj
        top=max(p,key=p.get); c=p[top]/w.sum(); eff=top if c>=cut else 'llm'
        ok+=eff==y[i]; bad+=(y[i]=='llm' and eff!='llm')
      print(f"k={k} temp={temp} cut={cut} correct {ok}/36 llm-elsewhere {bad}")
