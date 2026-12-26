# Prepared prints

A prepared print is a private selection of one reviewed library file, sliced plate and printer. It stays outside the queue. The first release supports signed-in accounts with personal, managed library uploads.

## In the workshop

Use the 3D Printing project to request a model or a change. Review the workshop check and any material, routing or quality issues. Authorize adding the selected file to Bambuddy when ready. The project verifies the upload before publishing the selection.

Open **Review & Print** in the reply or on Home. The movable **Ready to print** panel in Focus and Studio appears only for a printer with pending selections. The thumbnail opens the plate preview. **Make changes** opens a draft in the original T3 conversation when the project provided its identifiers. The link shares the environment, thread and preparation identifiers with the T3 link handler. The draft waits for you to edit and send it.

Check the current material mapping, remaining filament, print settings and physical build plate before submitting. The material and time estimates in the summary reflect preparation time. Close the dialog to keep the selection for later. Dismissing a selection from Home keeps the file in the library. To print again after submission, use the normal Library or print history workflow.

## Agent handoff

The project performs a fresh workshop check before authorized staging or manual handoff. Keep the report, editable source, review and verification receipts in the project. Only a selected, verified plate goes to Bambuddy. Alternate designs can remain in the library. Give separate jobs different job keys, including separately intended plates of the same project.

- POST `/api/v1/library/prepared-prints` as the upload owner with library read and upload access and the printer in scope. The request schema is `Preparation` in the prepared prints route. Use the exact managed file ID, lowercase SHA-256, plate, printer, stable job key, display title and revision. Keep private paths, credentials and conversation contents out of all fields.
- Use the returned ID to build `/files?prepared=<id>` on the user's Bambuddy origin. Sign-in preserves this path. A matching retry returns the same ID. Publishing a new revision for the same job and printer retires its previous link. On a conflict, check the selected revision and review details before publishing with a fresh revision. Do not retry an upload blindly.
- GET the collection for active selections or GET a single ID to validate its file and plate. If a deep link has expired, return to Home. Never substitute the first plate, another printer, or a similarly named file.
- DELETE a single ID as the signed-in owner to dismiss it. Only the normal human print form adds a queue item in this workflow. It passes the preparation ID along with the exact file, printer and plate. The server rechecks the bytes and claims the preparation in the same transaction. If the response is lost, inspect the queue before taking further action.

The existing file upload, queue, manual start, dispatch and printer permissions remain independent. Giving an integration permission to publish preparations does not require granting queue or printer control. The additive `prepared_prints` table is created by normal startup. Older servers have no handoff endpoint. Keep the verified file in the library and retry registration after upgrade.
