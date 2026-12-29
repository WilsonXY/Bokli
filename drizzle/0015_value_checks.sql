CREATE TRIGGER daily_sheets_date_insert BEFORE INSERT ON daily_sheets
WHEN (NEW.date IS NOT date(NEW.date) OR length(NEW.date)<>10)
BEGIN SELECT RAISE(ABORT, 'BOKLI_INVALID_DATE'); END;
--> statement-breakpoint
CREATE TRIGGER daily_sheets_date_update BEFORE UPDATE ON daily_sheets
WHEN (NEW.date IS NOT OLD.date AND (NEW.date IS NOT date(NEW.date) OR length(NEW.date)<>10))
BEGIN SELECT RAISE(ABORT, 'BOKLI_INVALID_DATE'); END;
--> statement-breakpoint
CREATE TRIGGER operating_expenses_month_insert BEFORE INSERT ON operating_expenses
WHEN (NEW.month||'-01' IS NOT date(NEW.month||'-01') OR length(NEW.month)<>7)
BEGIN SELECT RAISE(ABORT, 'BOKLI_INVALID_MONTH'); END;
--> statement-breakpoint
CREATE TRIGGER operating_expenses_month_update BEFORE UPDATE ON operating_expenses
WHEN (NEW.month IS NOT OLD.month AND (NEW.month||'-01' IS NOT date(NEW.month||'-01') OR length(NEW.month)<>7))
BEGIN SELECT RAISE(ABORT, 'BOKLI_INVALID_MONTH'); END;
--> statement-breakpoint
CREATE TRIGGER month_closes_month_insert BEFORE INSERT ON month_closes
WHEN (NEW.month||'-01' IS NOT date(NEW.month||'-01') OR length(NEW.month)<>7)
BEGIN SELECT RAISE(ABORT, 'BOKLI_INVALID_MONTH'); END;
--> statement-breakpoint
CREATE TRIGGER month_close_events_month_insert BEFORE INSERT ON month_close_events
WHEN (NEW.month||'-01' IS NOT date(NEW.month||'-01') OR length(NEW.month)<>7)
BEGIN SELECT RAISE(ABORT, 'BOKLI_INVALID_MONTH'); END;
--> statement-breakpoint
CREATE TRIGGER month_closes_gross_insert BEFORE INSERT ON month_closes
WHEN NEW.gross_sen IS NOT NEW.revenue_sen-NEW.daily_cost_sen
BEGIN SELECT RAISE(ABORT, 'BOKLI_GROSS_MISMATCH'); END;
--> statement-breakpoint
CREATE TRIGGER month_closes_gross_update BEFORE UPDATE ON month_closes
WHEN (NEW.revenue_sen IS NOT OLD.revenue_sen OR NEW.daily_cost_sen IS NOT OLD.daily_cost_sen OR NEW.gross_sen IS NOT OLD.gross_sen) AND NEW.gross_sen IS NOT NEW.revenue_sen-NEW.daily_cost_sen
BEGIN SELECT RAISE(ABORT, 'BOKLI_GROSS_MISMATCH'); END;
--> statement-breakpoint
CREATE TRIGGER daily_sheets_sen_insert BEFORE INSERT ON daily_sheets
WHEN typeof(NEW.cash_sen)<>'integer' OR typeof(NEW.tng_sen)<>'integer'
BEGIN SELECT RAISE(ABORT, 'BOKLI_INVALID_SEN'); END;
--> statement-breakpoint
CREATE TRIGGER daily_sheets_sen_update BEFORE UPDATE ON daily_sheets
WHEN (NEW.cash_sen IS NOT OLD.cash_sen AND typeof(NEW.cash_sen)<>'integer') OR (NEW.tng_sen IS NOT OLD.tng_sen AND typeof(NEW.tng_sen)<>'integer')
BEGIN SELECT RAISE(ABORT, 'BOKLI_INVALID_SEN'); END;
--> statement-breakpoint
CREATE TRIGGER cost_lines_sen_insert BEFORE INSERT ON cost_lines
WHEN typeof(NEW.amount_sen)<>'integer'
BEGIN SELECT RAISE(ABORT, 'BOKLI_INVALID_SEN'); END;
--> statement-breakpoint
CREATE TRIGGER cost_lines_sen_update BEFORE UPDATE ON cost_lines
WHEN (NEW.amount_sen IS NOT OLD.amount_sen AND typeof(NEW.amount_sen)<>'integer')
BEGIN SELECT RAISE(ABORT, 'BOKLI_INVALID_SEN'); END;
--> statement-breakpoint
CREATE TRIGGER operating_expenses_sen_insert BEFORE INSERT ON operating_expenses
WHEN typeof(NEW.amount_sen)<>'integer'
BEGIN SELECT RAISE(ABORT, 'BOKLI_INVALID_SEN'); END;
--> statement-breakpoint
CREATE TRIGGER operating_expenses_sen_update BEFORE UPDATE ON operating_expenses
WHEN (NEW.amount_sen IS NOT OLD.amount_sen AND typeof(NEW.amount_sen)<>'integer')
BEGIN SELECT RAISE(ABORT, 'BOKLI_INVALID_SEN'); END;
--> statement-breakpoint
CREATE TRIGGER month_closes_sen_insert BEFORE INSERT ON month_closes
WHEN typeof(NEW.revenue_sen)<>'integer' OR typeof(NEW.daily_cost_sen)<>'integer' OR typeof(NEW.gross_sen)<>'integer' OR typeof(NEW.operating_sen)<>'integer' OR typeof(NEW.net_sen)<>'integer' OR typeof(NEW.cash_on_hand_sen) NOT IN ('integer','null') OR typeof(NEW.tng_on_hand_sen) NOT IN ('integer','null')
BEGIN SELECT RAISE(ABORT, 'BOKLI_INVALID_SEN'); END;
--> statement-breakpoint
CREATE TRIGGER month_closes_sen_update BEFORE UPDATE ON month_closes
WHEN (NEW.revenue_sen IS NOT OLD.revenue_sen AND typeof(NEW.revenue_sen)<>'integer') OR (NEW.daily_cost_sen IS NOT OLD.daily_cost_sen AND typeof(NEW.daily_cost_sen)<>'integer') OR (NEW.gross_sen IS NOT OLD.gross_sen AND typeof(NEW.gross_sen)<>'integer') OR (NEW.operating_sen IS NOT OLD.operating_sen AND typeof(NEW.operating_sen)<>'integer') OR (NEW.net_sen IS NOT OLD.net_sen AND typeof(NEW.net_sen)<>'integer') OR (NEW.cash_on_hand_sen IS NOT OLD.cash_on_hand_sen AND typeof(NEW.cash_on_hand_sen) NOT IN ('integer','null')) OR (NEW.tng_on_hand_sen IS NOT OLD.tng_on_hand_sen AND typeof(NEW.tng_on_hand_sen) NOT IN ('integer','null'))
BEGIN SELECT RAISE(ABORT, 'BOKLI_INVALID_SEN'); END;
