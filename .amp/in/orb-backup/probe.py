import json, sys, math, time, urllib.request, yaml
url = sys.argv[1]; shots = int(sys.argv[2])
turns = yaml.safe_load(open('docs/route-eval/turns.yaml'))['turns']
INSTR = open('.amp/in/orb-backup/instr.txt').read()
NUM = {'1':'deterministic','2':'decision','3':'llm'}
INV = {v:k for k,v in NUM.items()}
def ask(t):
    msgs=[{"role":"system","content":INSTR}]
    if shots:
        ex=[x for x in turns if x['id']!=t['id']]
        # balanced: first `shots` per route
        pick=[]
        for r in NUM.values(): pick += [x for x in ex if x['route']==r][:shots]
        for x in pick:
            msgs += [{"role":"user","content":x['text']},{"role":"assistant","content":INV[x['route']]}]
    msgs.append({"role":"user","content":t['text']})
    body={"model":"x","temperature":0,"max_tokens":1,"logprobs":True,"top_logprobs":10,"chat_template_kwargs":{"enable_thinking":False},"messages":msgs}
    r=json.load(urllib.request.urlopen(urllib.request.Request(url,json.dumps(body).encode(),{"content-type":"application/json"})))
    p={k:0.0 for k in NUM}
    for e in r['choices'][0]['logprobs']['content'][0]['top_logprobs']:
        k=e['token'].strip()
        if k in p: p[k]+=math.exp(e['logprob'])
    s=sum(p.values()) or 1
    return {NUM[k]:v/s for k,v in p.items()}
ok=0; wrong_llm=0; rows=[]
t0=time.time()
for t in turns:
    pr=ask(t); top=max(pr,key=pr.get); conf=pr[top]
    eff = top if conf>=0.7 else 'llm'
    ok += eff==t['route']; wrong_llm += (t['route']=='llm' and eff!='llm')
    rows.append((t['id'],t['route'],top,round(conf,2)))
for r in rows: print(*r)
print('correct@0.7',ok,'/',len(turns),'llm sent elsewhere',wrong_llm,'secs',round(time.time()-t0))
