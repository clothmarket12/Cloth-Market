import re, json, html

with open(r'e:\My Apps and websites\ClothMarket\docs\ClothMarket-Audit-Report.html', encoding='utf-8') as f:
    doc = f.read()

idx = doc.find('{"id":"PERF-022"')
end = doc.find('{"id":"PERF-023"', idx)
if end == -1:
    end = idx + 6000
entry = doc[idx:end]
# find the closing of the PERF-022 object: scan for "}, at top-level-ish
try:
    d = json.loads(entry[:entry.rfind('}') + 1])
    for k, v in d.items():
        print('== ' + k.upper())
        print(v)
        print()
except Exception as e:
    print('json fail:', e)
    # fallback regex field extraction
    for k in ['problem', 'evidence', 'impact', 'recommendation']:
        m = re.search(r'"%s":"((?:[^"\\]|\\.)*)"' % k, entry)
        if m:
            val = m.group(1)
            val = val.replace('\\n', '\n').replace('\\t', '\t').replace('\\"', '"').replace("\\'", "'")
            print('== ' + k.upper())
            print(html.unescape(val))
            print()
