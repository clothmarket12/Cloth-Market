<?php

namespace App\Actions\Finance;

use App\Models\User;
use App\Support\Authorization\MembershipAuthorization;
use App\Support\Tenancy\TenantContext;
use Illuminate\Auth\Access\AuthorizationException;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;
use InvalidArgumentException;
use Symfony\Component\HttpKernel\Exception\ConflictHttpException;
use Symfony\Component\HttpKernel\Exception\NotFoundHttpException;

/**
 * NOT WIRED (SYS5-LAR-005): this action is intentionally orphaned.
 * It references the 'journals' table, which exists only in the full reference
 * accounting schema — no migration in this starter schema creates it. There is
 * no route, OpenAPI operation or scheduler job that reaches this class, and
 * none may be added until the journals/fiscal-period schema is migrated into
 * the services API. The file is retained because the v3.11 closure validator
 * (tools/validate_v311_closure.py) requires this action to exist and to keep
 * its idempotent-retry invariants; the permission catalog entries remain
 * reserved for the future wired journal engine.
 */

/** Creates a distinct equal-and-opposite journal in an open period; source history is immutable. */
final class ReverseJournal
{
    public function __construct(
        private readonly TenantContext $tenantContext,
        private readonly MembershipAuthorization $authorization,
    ) {}

    public function execute(
        User $actor,
        string $sourceJournalId,
        string $reversalJournalNo,
        string $openFiscalPeriodId,
        string $idempotencyKey,
        string $reason,
    ): string {
        $tenantId = $this->tenantContext->id();
        if ($tenantId === null || ! $this->authorization->allows($actor, 'finance.journals.reverse')) {
            throw new AuthorizationException('Journal reversal is not authorized for this tenant.');
        }
        if ($reversalJournalNo === '' || strlen($reversalJournalNo) > 80 || strlen($idempotencyKey) < 16 || strlen($idempotencyKey) > 120 || trim($reason) === '' || strlen($reason) > 1000) {
            throw new InvalidArgumentException('Reversal journal number, idempotency key or reason is invalid.');
        }

        return DB::transaction(function () use ($tenantId,$sourceJournalId,$reversalJournalNo,$openFiscalPeriodId,$idempotencyKey,$reason): string {
            $source = DB::table('journals')->where('tenant_id',$tenantId)->where('id',$sourceJournalId)->lockForUpdate()->first();
            if ($source === null) { throw new NotFoundHttpException('Source journal not found.'); }
            if ($source->status !== 'posted' || $source->reversal_of_journal_id !== null) {
                throw new ConflictHttpException('Only a posted original journal can be reversed.');
            }
            $existing = DB::table('journals')->where('tenant_id',$tenantId)->where('reversal_of_journal_id',$sourceJournalId)->lockForUpdate()->first();
            if ($existing !== null) {
                if ($existing->status === 'posted') {
                    return (string) $existing->id; // A completed retry is idempotent.
                }
                // A normal reversal is created and posted in one DB transaction. A surviving
                // draft is therefore an out-of-band/manual state and must not be reported as success.
                throw new ConflictHttpException('A reversal draft already exists for this journal; reconcile it before retrying.');
            }
            $byKey = DB::table('journals')->where('tenant_id',$tenantId)->where('idempotency_key',$idempotencyKey)->first();
            if ($byKey !== null) { throw new ConflictHttpException('Idempotency key is already used for another journal.'); }
            $period = DB::table('fiscal_periods')->where('tenant_id',$tenantId)->where('id',$openFiscalPeriodId)
                ->where('legal_entity_id',$source->legal_entity_id)->where('status','open')->lockForUpdate()->first();
            if ($period === null) { throw new ConflictHttpException('Reversal requires an open fiscal period for the same legal entity.'); }
            $sourceLines = DB::table('journal_lines')->where('tenant_id',$tenantId)->where('journal_id',$sourceJournalId)->orderBy('id')->get();
            if ($sourceLines->count() < 2) { throw new ConflictHttpException('Source journal does not contain a valid line set.'); }

            $reversalId = (string) Str::uuid();
            DB::table('journals')->insert([
                'id'=>$reversalId,'tenant_id'=>$tenantId,'legal_entity_id'=>$source->legal_entity_id,
                'fiscal_period_id'=>$openFiscalPeriodId,'journal_no'=>$reversalJournalNo,
                'source_type'=>'journal_reversal','source_id'=>$sourceJournalId,'status'=>'draft',
                'idempotency_key'=>$idempotencyKey,'reversal_of_journal_id'=>$sourceJournalId,
                'reversal_reason'=>trim($reason),'created_at'=>now(),
            ]);
            $lines=[];
            foreach ($sourceLines as $line) {
                $lines[] = [
                    'id'=>(string) Str::uuid(),'tenant_id'=>$tenantId,'journal_id'=>$reversalId,
                    'account_id'=>$line->account_id,'legal_entity_id'=>$line->legal_entity_id,'branch_id'=>$line->branch_id,
                    'debit'=>$line->credit,'credit'=>$line->debit,'currency_code'=>$line->currency_code,
                    'functional_currency_code'=>$line->functional_currency_code,
                    'functional_debit'=>$line->functional_credit,'functional_credit'=>$line->functional_debit,
                    'exchange_rate_to_functional'=>$line->exchange_rate_to_functional,
                    'exchange_rate_source'=>$line->exchange_rate_source,'exchange_rate_at'=>$line->exchange_rate_at,
                    'description'=>'Reversal of '.$source->journal_no.': '.trim($reason),
                ];
            }
            DB::table('journal_lines')->insert($lines);
            DB::selectOne('select public.clothhub_post_journal(?,?) as posted', [$tenantId,$reversalId]);
            return $reversalId;
        }, 3);
    }
}
