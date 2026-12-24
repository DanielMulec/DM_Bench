import json,sys,collections
c=collections.Counter()
for l in open(sys.argv[1]):
    o=json.loads(l); m=o['msg']
    if o['dir'] not in ('in','out') or not isinstance(m,dict): continue
    k=m.get('type')
    if k=='system': k+='/'+m.get('subtype','')
    elif k=='stream_event':
        e=m['event']; k+='/'+e['type']
        if e['type']=='content_block_delta': k+='/'+e['delta']['type']
        if e['type']=='content_block_start': k+='/'+e['content_block']['type']
    elif k=='control_request': k+='/'+m['request']['subtype']
    elif k in ('assistant','user'):
        ct=m['message']['content']
        kinds=','.join(sorted({b['type'] for b in ct})) if isinstance(ct,list) else 'str'
        k+='/'+kinds+('/sub' if m.get('parent_tool_use_id') else '')+('/replay' if m.get('isReplay') else '')+('/synthetic' if m.get('isSynthetic') else '')
    elif k=='result': k+='/'+m.get('subtype','')
    c[o['dir']+' '+k]+=1
for k,v in sorted(c.items()): print(v,k)
