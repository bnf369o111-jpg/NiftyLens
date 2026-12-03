-- CreateEnum
CREATE TYPE "StrategySource" AS ENUM ('BUILDER', 'TEMPLATE', 'TRADEBOOK_SYNC', 'CSV_IMPORT');

-- CreateEnum
CREATE TYPE "PaperPositionStatus" AS ENUM ('OPEN', 'CLOSED');

-- CreateEnum
CREATE TYPE "PriceSource" AS ENUM ('LIVE_BYOK', 'DELAYED', 'EOD', 'SIMULATED');

-- CreateEnum
CREATE TYPE "IngestStatus" AS ENUM ('PENDING', 'OK', 'FAILED');

-- CreateEnum
CREATE TYPE "OiBuildup" AS ENUM ('LONG_BUILDUP', 'SHORT_BUILDUP', 'SHORT_COVERING', 'LONG_UNWINDING');

-- CreateTable
CREATE TABLE "saved_strategies" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "underlying" TEXT NOT NULL,
    "template" TEXT,
    "source" "StrategySource" NOT NULL DEFAULT 'BUILDER',
    "legs" JSONB NOT NULL,
    "notes" TEXT,
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "saved_strategies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "paper_accounts" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "starting_capital" DECIMAL(14,2) NOT NULL DEFAULT 500000,
    "cash" DECIMAL(14,2) NOT NULL DEFAULT 500000,
    "margin_blocked" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "realized_pnl" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "reset_count" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "paper_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "paper_positions" (
    "id" TEXT NOT NULL,
    "account_id" TEXT NOT NULL,
    "strategy_id" TEXT,
    "name" TEXT NOT NULL,
    "underlying" TEXT NOT NULL,
    "status" "PaperPositionStatus" NOT NULL DEFAULT 'OPEN',
    "margin_blocked" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "realized_pnl" DECIMAL(14,2),
    "notes" TEXT,
    "opened_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closed_at" TIMESTAMP(3),
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "paper_positions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "paper_trades" (
    "id" TEXT NOT NULL,
    "position_id" TEXT NOT NULL,
    "side" "LegSide" NOT NULL,
    "option_type" "OptionType",
    "strike" DECIMAL(12,2),
    "expiry" DATE NOT NULL,
    "lots" INTEGER NOT NULL,
    "lot_size" INTEGER NOT NULL,
    "price" DECIMAL(12,2) NOT NULL,
    "charges" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "price_source" "PriceSource" NOT NULL,
    "instrument_key" TEXT,
    "iv" DECIMAL(8,6),
    "executed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "paper_trades_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "eod_bhavcopy_files" (
    "id" TEXT NOT NULL,
    "trade_date" DATE NOT NULL,
    "segment" TEXT NOT NULL DEFAULT 'FO',
    "source_url" TEXT NOT NULL,
    "sha256" TEXT,
    "row_count" INTEGER NOT NULL DEFAULT 0,
    "status" "IngestStatus" NOT NULL DEFAULT 'PENDING',
    "error" TEXT,
    "ingested_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "eod_bhavcopy_files_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "eod_option_quotes" (
    "id" BIGSERIAL NOT NULL,
    "trade_date" DATE NOT NULL,
    "symbol" TEXT NOT NULL,
    "expiry" DATE NOT NULL,
    "strike" DECIMAL(12,2) NOT NULL,
    "option_type" "OptionType" NOT NULL,
    "close" DECIMAL(12,2) NOT NULL,
    "settle" DECIMAL(12,2) NOT NULL,
    "prev_close" DECIMAL(12,2),
    "underlying" DECIMAL(12,2),
    "oi" BIGINT NOT NULL,
    "oi_change" BIGINT NOT NULL,
    "volume" BIGINT NOT NULL,
    "lot_size" INTEGER NOT NULL,
    "iv" DECIMAL(8,6),
    "delta" DECIMAL(8,6),

    CONSTRAINT "eod_option_quotes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "eod_underlying_metrics" (
    "id" TEXT NOT NULL,
    "trade_date" DATE NOT NULL,
    "symbol" TEXT NOT NULL,
    "spot" DECIMAL(12,2) NOT NULL,
    "futures_near" DECIMAL(12,2),
    "futures_next" DECIMAL(12,2),
    "near_expiry" DATE NOT NULL,
    "next_expiry" DATE,
    "atm_iv_near" DECIMAL(8,6),
    "atm_iv_next" DECIMAL(8,6),
    "iv_rank" DECIMAL(6,2),
    "iv_percentile" DECIMAL(6,2),
    "skew_25d" DECIMAL(8,6),
    "pcr_oi" DECIMAL(8,4),
    "pcr_volume" DECIMAL(8,4),
    "max_pain" DECIMAL(12,2),
    "total_ce_oi" BIGINT NOT NULL DEFAULT 0,
    "total_pe_oi" BIGINT NOT NULL DEFAULT 0,
    "ce_oi_change" BIGINT NOT NULL DEFAULT 0,
    "pe_oi_change" BIGINT NOT NULL DEFAULT 0,
    "fut_oi" BIGINT,
    "fut_oi_change" BIGINT,
    "buildup" "OiBuildup",
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "eod_underlying_metrics_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "saved_strategies_user_id_idx" ON "saved_strategies"("user_id");

-- CreateIndex
CREATE INDEX "saved_strategies_user_id_underlying_idx" ON "saved_strategies"("user_id", "underlying");

-- CreateIndex
CREATE UNIQUE INDEX "paper_accounts_user_id_key" ON "paper_accounts"("user_id");

-- CreateIndex
CREATE INDEX "paper_positions_account_id_status_idx" ON "paper_positions"("account_id", "status");

-- CreateIndex
CREATE INDEX "paper_positions_strategy_id_idx" ON "paper_positions"("strategy_id");

-- CreateIndex
CREATE INDEX "paper_trades_position_id_idx" ON "paper_trades"("position_id");

-- CreateIndex
CREATE UNIQUE INDEX "eod_bhavcopy_files_trade_date_key" ON "eod_bhavcopy_files"("trade_date");

-- CreateIndex
CREATE INDEX "eod_option_quotes_symbol_trade_date_idx" ON "eod_option_quotes"("symbol", "trade_date");

-- CreateIndex
CREATE UNIQUE INDEX "eod_option_quotes_trade_date_symbol_expiry_strike_option_ty_key" ON "eod_option_quotes"("trade_date", "symbol", "expiry", "strike", "option_type");

-- CreateIndex
CREATE INDEX "eod_underlying_metrics_trade_date_idx" ON "eod_underlying_metrics"("trade_date");

-- CreateIndex
CREATE UNIQUE INDEX "eod_underlying_metrics_symbol_trade_date_key" ON "eod_underlying_metrics"("symbol", "trade_date");

-- AddForeignKey
ALTER TABLE "saved_strategies" ADD CONSTRAINT "saved_strategies_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "paper_accounts" ADD CONSTRAINT "paper_accounts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "paper_positions" ADD CONSTRAINT "paper_positions_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "paper_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "paper_positions" ADD CONSTRAINT "paper_positions_strategy_id_fkey" FOREIGN KEY ("strategy_id") REFERENCES "saved_strategies"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "paper_trades" ADD CONSTRAINT "paper_trades_position_id_fkey" FOREIGN KEY ("position_id") REFERENCES "paper_positions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

