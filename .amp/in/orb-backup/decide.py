import json, sys, math, urllib.request, yaml
turns = yaml.safe_load(open('docs/route-eval/decisions.yaml'))['turns']
SYS="Answer the yes/no question asked in this request, judging only the text given in it.\n\nyes: The answer to the question is yes.\nno: The answer to the question is no.\n\nAnswer with yes or no only."
for t in turns:
    body={"model":"x","temperature":0,"max_tokens":1,"logprobs":True,"top_logprobs":10,"chat_template_kwargs":{"enable_thinking":False},"messages":[{"role":"system","content":SYS},{"role":"user","content":t['text']}]}
    r=json.load(urllib.request.urlopen(urllib.request.Request(sys.argv[1],json.dumps(body).encode(),{"content-type":"application/json"})))
    p={'yes':0,'no':0}
    for e in r['choices'][0]['logprobs']['content'][0]['top_logprobs']:
        k=e['token'].strip().lower()
        if k in p: p[k]+=math.exp(e['logprob'])
    y=p['yes']/((p['yes']+p['no']) or 1)
    ans='yes' if y>=0.8 else 'no' if y<=0.2 else 'unsure'
    print(t['id'], t['answer'], ans, round(y,2))
