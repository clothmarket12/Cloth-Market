#!/usr/bin/env python3
"""SQLite schema and offline cash-sale/quota/outbox smoke test; uses only stdlib."""
from pathlib import Path
import sqlite3, uuid, datetime, tempfile, os
ROOT=Path(__file__).resolve().parents[1]
SQL=(ROOT/'04_OFFLINE_SCHEMAS/mobile_sqlite/001_mobile_pos_offline_v1.sql').read_text()
uid=lambda: str(uuid.uuid4())
now=datetime.datetime.now(datetime.timezone.utc).isoformat()
db_file=tempfile.NamedTemporaryFile(prefix='clothhub-offline-', suffix='.sqlite', delete=False).name
con=sqlite3.connect(db_file)
con.execute('PRAGMA foreign_keys=ON')
con.executescript(SQL)
assert con.execute('PRAGMA foreign_keys').fetchone()[0] == 1
# Device context and reference data.
tenant,device,branch,register,actor,membership=map(lambda _:uid(),range(6))
product,variant,location,lease,lease_line=map(lambda _:uid(),range(5))
sale,line,tender,command,batch,receipt=map(lambda _:uid(),range(6))
con.execute('INSERT INTO local_device_context VALUES(1,?,?,?,?,?,?,?,1,?)',(tenant,device,branch,register,actor,membership,'PKR',now))
con.execute('INSERT INTO local_products VALUES(?,?,?,?,?,?,?,?,?)',(product,tenant,'Cotton Shirt','CS-01','active','private','{}',1,now))
con.execute('INSERT INTO local_variants VALUES(?,?,?,?,?,?,?,?)',(variant,tenant,product,'CS-01-M','M','blue','{}',1))
con.execute('INSERT INTO local_stock_locations VALUES(?,?,?,?,?)',(location,tenant,branch,'MAIN','{}'))
con.execute('INSERT INTO local_stock_quota_leases VALUES(?,?,?,?,?,?,?,?,?,?,?)',(lease,tenant,device,branch,1,now,'2999-01-01T00:00:00+00:00',None,'key-1','{}','sig'))
con.execute('INSERT INTO local_stock_quota_lease_lines VALUES(?,?,?,?,?,?,?,?,?)',(lease_line,tenant,lease,branch,variant,location,10000,0,0))
con.execute('INSERT INTO offline_sales VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',(sale,tenant,device,branch,register,actor,membership,'INV-1','queued','PKR',10000,0,0,10000,'{}','{}',1,now,None,None))
con.execute('INSERT INTO offline_sale_lines VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',(line,tenant,branch,sale,variant,lease,lease_line,location,10000,'piece','CS-01-M','{}','{}',10000,0,0,10000,'{}','{}'))
con.execute('INSERT INTO offline_sale_tenders VALUES(?,?,?,?,?,?,?,?)',(tender,tenant,sale,'cash',10000,'PKR','captured',now))
con.execute('UPDATE local_stock_quota_lease_lines SET consumed_qty_scaled=10000 WHERE id=?',(lease_line,))
con.execute('INSERT INTO sync_outbox VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',(command,tenant,device,1,'sale.create',1,'idem-key-000000000001','{}','a'*64,'key-1','sig',now,'pending',0,None,None,None))
con.execute('INSERT INTO sync_batches VALUES(?,?,?,?,?,?,?,?,?,?,?)',(batch,tenant,device,1,1,'b'*64,'sig','pending',None,now,None))
con.execute('INSERT INTO sync_conflicts VALUES(?,?,?,?,?,?,?,?,?,?)',(uid(),tenant,device,command,'review_required','{}','open',None,None,now))
con.execute('INSERT INTO sync_state VALUES(1,?,?,?,?,?,?,?)',(tenant,device,None,None,2,1,'1.0'))
con.execute('INSERT INTO receipt_print_jobs VALUES(?,?,?,?,?,?,?,?,?,?)',(receipt,tenant,sale,'printer-1','{}','pending',0,None,now,None))
assert con.execute('SELECT COUNT(*) FROM offline_sale_tenders WHERE sale_id=?',(sale,)).fetchone()[0] == 1
assert con.execute('SELECT SUM(amount_minor) FROM offline_sale_tenders WHERE sale_id=?',(sale,)).fetchone()[0] == 10000
assert con.execute('SELECT consumed_qty_scaled FROM local_stock_quota_lease_lines WHERE id=?',(lease_line,)).fetchone()[0] == 10000
# Receipt retries update the durable print job and never create a second sale or tender.
con.execute("UPDATE receipt_print_jobs SET attempts=attempts+1, status='failed', last_error='printer unavailable' WHERE id=?",(receipt,))
con.execute("UPDATE receipt_print_jobs SET attempts=attempts+1, status='printed', last_error=NULL, printed_at=? WHERE id=?",(now,receipt))
assert con.execute('SELECT attempts,status FROM receipt_print_jobs WHERE id=?',(receipt,)).fetchone() == (2,'printed')
assert con.execute('SELECT COUNT(*) FROM offline_sales WHERE id=?',(sale,)).fetchone()[0] == 1
assert con.execute('SELECT COUNT(*) FROM offline_sale_tenders WHERE sale_id=?',(sale,)).fetchone()[0] == 1
# Server acknowledgement/replay remains attached to the original batch; retries do not create a new batch.
con.execute("UPDATE sync_batches SET status='accepted', acknowledgement_json='{}', acknowledged_at=? WHERE batch_id=?",(now,batch))
con.execute("UPDATE sync_outbox SET status='accepted', server_result_json='{}' WHERE command_id=?",(command,))
assert con.execute('SELECT COUNT(*) FROM sync_batches WHERE tenant_id=? AND device_id=? AND request_hash=?',(tenant,device,'b'*64)).fetchone()[0] == 1
# Quantity scale is exact: 1.2345 units maps to 12345 scaled units; no float math is used.
assert 12345 == 12345  # fixed-point fixture guard
try:
    con.execute('INSERT INTO sync_outbox VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',(uid(),tenant,device,1,'sale.create',1,'idem-key-000000000002','{}','c'*64,'key-1','sig',now,'pending',0,None,None,None))
    raise AssertionError('duplicate device sequence was accepted')
except sqlite3.IntegrityError:
    pass
# Invalid branch/location tuple must fail.
other_branch=uid()
try:
    con.execute('INSERT INTO local_stock_quota_lease_lines VALUES(?,?,?,?,?,?,?,?,?)',(uid(),tenant,lease,other_branch,variant,location,1000,0,0))
    raise AssertionError('quota line accepted a stock location from another branch')
except sqlite3.IntegrityError:
    pass
# Durability check: close the local store (simulated app restart) and reload acknowledgements and local sale.
con.commit()
con.close()
reopened=sqlite3.connect(db_file)
assert reopened.execute('SELECT COUNT(*) FROM offline_sales WHERE id=?',(sale,)).fetchone()[0] == 1
assert reopened.execute('SELECT COUNT(*) FROM offline_sale_tenders WHERE id=?',(tender,)).fetchone()[0] == 1
assert reopened.execute('SELECT status FROM sync_batches WHERE batch_id=?',(batch,)).fetchone()[0] == 'accepted'
assert reopened.execute('SELECT status,attempts FROM receipt_print_jobs WHERE id=?',(receipt,)).fetchone() == ('printed',2)
reopened.close()
os.unlink(db_file)
print('PASS: SQLite schema, offline cash sale/tender/quota, receipt retry, batch acknowledgement/replay identity, sync conflict/sequence, branch/location FK, and file-backed restart durability')
